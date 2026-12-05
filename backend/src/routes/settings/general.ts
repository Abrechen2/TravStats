import { Router, Response, NextFunction } from "express";
import { z } from "zod";
import { Prisma } from "../../prisma";
import { AuthRequest } from "../../middleware/auth";
import { isSharedDemoUser } from "../../middleware/demoGuard";
import { prisma } from "../../db";
import logger from "../../utils/logger";
import {
  SettingsDataJson,
  SettingsResponse,
  UserSettingsUpdateData,
  defaultSettings,
  PLACEHOLDER_PROFILE_EMAIL,
} from "./types";
import { AVAILABLE_DOMAINS, DOMAIN_KEYS, type DomainKey } from "../../shared/domains";
import { keepUnknownDomains, unconfirmedDomainRemovals } from "../../services/domainVisibility";
import { ECB_CURRENCIES } from "../../shared/currencies";
import { COUNTRY_TIERS, parseCountryTier, type CountryTier } from "../../shared/countryEvidence";
import { getInstanceSettings } from "../../services/instanceSettingsService";
import { throughInternet } from "../../services/internetGate";
import {
  profileZoneBodySchema,
  profileZoneView,
  saveProfileZone,
} from "../../services/settings/profileZoneSettings";
import { recordHomeZoneIn } from "../../services/settings/homeZoneSpans";
import { profileZoneFromSettings } from "../../shared/time/profileZone";
import { isValidZone } from "../../shared/time/zonedParts";
import { parseSettingsLevel, settingsLevelSchema } from "../../shared/settingsLevel";
import { calendarFeedEnabled } from "../../services/calendarFeed/feedService";
import { homeSettingsView } from "../../services/home/homeStore";
import { canonicalProfilePictureUrl } from "../../services/files/privateFileUrls";
import {
  staySuggestionsSettingsSchema,
  suggestionSwitchesUpdate,
  suggestionSwitchesView,
  travPlanSettingsSchema,
  journeySuggestionsSettingsSchema,
  tripRecordingSettingsSchema,
  tripSuggestionsSettingsSchema,
  type SuggestionSwitchColumns,
} from "../../services/settings/suggestionSwitches";
import {
  accountPrefsUpdate,
  accountPrefsView,
  cruiseSeaDaysSettingsSchema,
  liveTrackingSettingsSchema,
  railImportSettingsSchema,
  tripDefaultsSettingsSchema,
  type AccountPrefsColumns,
} from "../../services/settings/accountPrefs";

/** Every flat switch column the response nests (forgejo#306, #316, #321). */
type AccountSwitchColumns = SuggestionSwitchColumns & AccountPrefsColumns;

const router = Router();

// Coerce empty string to undefined before email validation so the frontend
// can send back the cleared field without triggering a 400.
const emptyToUndef = (v: unknown): unknown => (v === "" ? undefined : v);

/**
 * The FX BASE is narrower than what you may record in. Everything converts
 * into it, so it has to be a currency with a dependable rate history — the 30
 * the ECB publishes, back to 1999. The UI states this at the field.
 */
type EcbCurrency = (typeof ECB_CURRENCIES)[number];
export const baseCurrencyField = z.enum(
  ECB_CURRENCIES as unknown as [EcbCurrency, ...EcbCurrency[]]
);

/** ISO 3166-1 alpha-2, upper-case — the same shape a v2 template's `markets` uses. */
export const homeCountryField = z.string().regex(/^[A-Z]{2}$/, "must be ISO 3166-1 alpha-2");

const settingsSchema = z
  .object({
    profile: z
      .object({
        username: z.string().optional(),
        // Real name (#241). Unlike everything else in this block these two do NOT
        // go into the settings JSON — they are columns on `User`, because the
        // header reads them from /auth/me. Empty string means "clear it", which is
        // why they are nullable and not run through `emptyToUndef`: dropping the
        // key would make a cleared field silently keep its old value, the exact
        // defect #198 was about.
        firstName: z.string().max(100).nullable().optional(),
        lastName: z.string().max(100).nullable().optional(),
        email: z.preprocess(emptyToUndef, z.string().email().optional()),
        // Self-hosted app behind an arbitrary domain/reverse proxy can't reliably
        // know its own public origin, so a same-origin path (e.g. the value
        // returned by POST /settings/profile-picture) is the normal case.
        // http(s):// is accepted for backwards compatibility with older rows
        // that stored an absolute URL. blob:/data: URLs are rejected — they're
        // client-local (or huge inline payloads) and don't survive a reload or
        // another device (see issue #186).
        profilePicture: z
          .string()
          .refine(
            (value) =>
              value.startsWith("https://") || value.startsWith("http://") || value.startsWith("/"),
            "Profile picture must be an HTTP(S) URL or a same-origin path"
          )
          .optional()
          .nullable(),
      })
      .partial()
      .optional(),
    display: z
      .object({
        theme: z.enum(["light", "dark"]).optional(),
        language: z.enum(["de", "en"]).optional(),
        // A name this runtime's tzdata does not know used to be stored and
        // then read as "no zone" by every status — refused instead (ADR 0002).
        timezone: z
          .string()
          .refine((zone) => isValidZone(zone), "ZONE_UNKNOWN")
          .optional(),
        timezoneFollowsDevice: z.boolean().optional(),
        dateFormat: z.enum(["DD.MM.YYYY", "MM/DD/YYYY", "YYYY-MM-DD"]).optional(),
        timeFormat: z.enum(["24h", "12h"]).optional(),
      })
      .partial()
      .optional(),
    units: z
      .object({
        distanceUnit: z.enum(["kilometers", "miles", "nautical_miles"]).optional(),
        // Names the unit of a bare baggage-allowance number ("23" reads
        // "23 kg"); nothing is converted (forgejo#186).
        weightUnit: z.enum(["kg", "lb"]).optional(),
        // How an airline is drawn in lists: the named brand tile (absent = "tile")
        // or the bare symbol without text ("icon").
        airlineLogoStyle: z.enum(["tile", "icon"]).optional(),
        // Any ISO 4217 alpha-3 code — see schemas/flight.ts for rationale.
        currency: z
          .string()
          .regex(/^[A-Z]{3}$/, "Must be a 3-letter ISO 4217 code (e.g. EUR, USD, INR)")
          .optional(),
      })
      .partial()
      .optional(),
    defaults: z
      .object({
        flightStatus: z.enum(["scheduled", "flown"]).optional(),
        // '' = "no default" — the flight form then starts unclassified (#256).
        seatClass: z.enum(["", "economy", "premium_economy", "business", "first"]).optional(),
        favoriteAirline: z.string().optional(),
        flightCategory: z.enum(["", "business", "private", "vacation"]).optional(),
      })
      .partial()
      .optional(),
    map: z
      .object({
        mapStyle: z.enum(["osm", "satellite"]).optional(),
        routeColor: z
          .string()
          .regex(/^#[0-9a-fA-F]{3,8}$/, "Must be a hex color")
          .optional(),
      })
      .partial()
      .optional(),
    notifications: z
      .object({
        flightReminder: z.enum(["off", "24h", "48h"]).optional(),
        checkInReminder: z.boolean().optional(),
        featureUpdates: z.boolean().optional(),
      })
      .partial()
      .optional(),
    autoUpdate: z
      .object({
        enabled: z.boolean().optional(),
        requireApproval: z.boolean().optional(),
        expiryHours: z.number().min(1).max(168).optional(), // 1 hour to 1 week
      })
      .partial()
      .optional(),
    historicalEnrichment: z
      .object({
        enabled: z.boolean().optional(),
        minConfidence: z.number().min(0).max(100).optional(),
        maxPerDay: z.number().min(1).max(1000).optional(),
      })
      .partial()
      .optional(),
    // Feature toggles the settings page shows and the client autosaves.
    //
    // Absent from this schema until 2026-09-10, so Zod stripped them silently:
    // the PUT answered 200, the block never reached the database, and a fresh
    // browser had cost tracking off and tail-number recording on again — the
    // second of those being a privacy choice the user had deliberately made
    // (audit finding AUD-017). A visible switch has to survive save → GET →
    // fresh client, or it is not a setting.
    features: z
      .object({
        enableCostTracking: z.boolean().optional(),
        trackAircraftRegistration: z.boolean().optional(),
      })
      .partial()
      .optional(),
    // Cruise-domain preferences. Own slice so the pattern stays clean when
    // hotel / POI domains add their own slices later.
    cruise: z
      .object({
        defaultLine: z.string().max(200).optional(),
        defaultCabinType: z.enum(["inside", "oceanview", "balcony", "suite"]).nullable().optional(),
        showCruiseArcs: z.boolean().optional(),
      })
      .partial()
      .optional(),
    enabledDomains: z
      .array(z.enum(DOMAIN_KEYS as unknown as [DomainKey, ...DomainKey[]]))
      .optional(),
    // The domain keys the writing client knows. Absent = an older client that
    // cannot have shown a switch for a newer domain (see `keepUnknownDomains`).
    knownDomains: z.array(z.string().max(32)).max(64).optional(),
    // Each domain this write switches off, named on purpose. A write that
    // shrinks `enabledDomains` without naming the removal is refused (UAT rc.45
    // B1, see `unconfirmedDomainRemovals`).
    removedDomains: z.array(z.string().max(32)).max(64).optional(),
    whatsNewSeenVersion: z.string().max(32).optional(),
    // Lodging-domain preference: single currency used to aggregate stay costs that
    // were originally billed in whatever currency the hotel uses.
    baseCurrency: baseCurrencyField.optional(),
    // Display currency (settings v3): null = follow baseCurrency. Display only.
    displayCurrency: baseCurrencyField.nullable().optional(),
    // Silent trip auto-creation during flight import (column-backed, default
    // true). The explicit "detect trips" button is not gated by this.
    autoCreateTrips: z.boolean().optional(),
    // Inbox suggestion switches (forgejo#306), column-backed like the one above.
    // Mail import results: file a mail with its entry on an exact match (spec 2026-11-30).
    mailAutoAttachExact: z.boolean().optional(),
    tripSuggestions: tripSuggestionsSettingsSchema.optional(),
    staySuggestions: staySuggestionsSettingsSchema.optional(),
    // Whether the Companion's trip positions are stored (forgejo#316).
    tripRecording: tripRecordingSettingsSchema.optional(),
    journeySuggestions: journeySuggestionsSettingsSchema.optional(), // owner, 2026-12-03
    travPlan: travPlanSettingsSchema.optional(), // TravPlan for this account (2026-10-27)
    // Settings prototype rows (forgejo#321), column-backed like the switches above.
    tripDefaults: tripDefaultsSettingsSchema.optional(),
    cruiseSeaDays: cruiseSeaDaysSettingsSchema.optional(),
    liveTracking: liveTrackingSettingsSchema.optional(),
    railImport: railImportSettingsSchema.optional(),
    /**
     * Which evidence tier the country headline counts from, for THIS user
     * (spec §3.2). `.nullable()` because null is a value and not an absence:
     * sending it clears the override and returns the account to the instance
     * default, while omitting the key leaves the choice alone.
     *
     * The enum comes from `COUNTRY_TIERS`, so the boundary can never accept a
     * vocabulary the counting rule does not know — and can never grow an
     * hours-based option, which §2 refuses on principle.
     */
    countryThreshold: z.enum(COUNTRY_TIERS).nullable().optional(),
    /**
     * Home country, ISO 3166-1 alpha-2 upper-case. It orders booking templates
     * (home market first) and never filters them — plan 2026-10-09 P5.
     * `null` clears it; omitting the key leaves it alone.
     */
    homeCountry: homeCountryField.nullable().optional(),
    // Standard or expert settings page (forgejo#321), column-backed. A plain
    // preference, so the demo account may change it like the theme.
    settingsLevel: settingsLevelSchema.optional(),
  })
  .partial();

export const settingsUpdateSchema = settingsSchema;

/**
 * The stored profile block with its identity answered from the account: the
 * username is the `User` row's (it cannot be renamed, AUD-025), and the
 * placeholder address older rows hold is dropped — an unknown e-mail is
 * absent, never a made-up one (audit F-002).
 */
function profileIdentity(
  stored: SettingsDataJson["profile"],
  username: string | null
): NonNullable<SettingsDataJson["profile"]> {
  const { email, username: storedUsername, ...rest } = stored ?? {};
  const realEmail = email && email !== PLACEHOLDER_PROFILE_EMAIL ? { email } : {};
  const name = username ?? storedUsername;
  return { ...rest, ...(name ? { username: name } : {}), ...realEmail };
}

/**
 * Build a SettingsResponse from a Prisma userSettings record.
 *
 * `betaFeaturesEnabled` is instance-level (AdminSettings), not user-level —
 * it rides along on this payload purely so the frontend learns the value at
 * boot without a second request. It is read-only here: the write path is the
 * admin-guarded PUT /api/v1/admin/instance-settings.
 *
 * `instanceCountryThreshold` rides along for the same reason and one more: the
 * user control has to NAME the default it falls back to ("Standard der Instanz
 * (Aufenthalt)"), and a client that guessed the word would say the wrong one on
 * any instance whose admin had changed it.
 */
function buildSettingsResponse(
  extra: {
    betaFeaturesEnabled: boolean;
    openDataEnabled: boolean;
    shareLinksEnabled: boolean;
    calendarFeedEnabled: boolean;
    countryThreshold: CountryTier;
    /**
     * Whether THIS account has any track evidence. Per-user, unlike the two
     * above — which is why the parameter is not called `instance`: a name that
     * said "instance" would invite the next reader to cache it across users.
     */
    hasCountryTracks: boolean;
  },
  name: {
    username: string | null;
    firstName: string | null;
    lastName: string | null;
  },
  /** Home, read through the one home module (`services/home/homeStore.ts`). */
  home: Awaited<ReturnType<typeof homeSettingsView>>,
  record: AccountSwitchColumns & {
    data: Prisma.JsonValue;
    autoUpdateEnabled: boolean;
    autoUpdateRequireApproval: boolean;
    autoUpdateExpiryHours: number;
    historicalEnrichmentEnabled: boolean | null;
    historicalEnrichmentMinConfidence: number | null;
    historicalEnrichmentMaxPerDay: number | null;
    enabledDomains: string[];
    baseCurrency: string;
    displayCurrency: string | null;
    autoCreateTrips: boolean;
    countryThreshold: string | null;
    homeCountry: string | null;
    settingsLevel: string;
  }
): SettingsResponse {
  const baseData = (
    typeof record.data === "object" && record.data !== null ? record.data : {}
  ) as SettingsDataJson;

  return {
    ...baseData,
    // After the spread: an old blob holds only the legacy key, and both keys
    // are answered from the periods it migrates to.
    ...home,
    // The name is not in the blob — it is read from the user row and merged in
    // here, so the settings page and the header cannot drift apart (#241).
    profile: {
      ...profileIdentity(baseData.profile, name.username),
      // A stored avatar URL in the legacy `<name>.jpg` form is answered in its
      // extension-less form, so clients never request the cacheable one
      // (forgejo#284). The blob is not rewritten; the old URL still redirects.
      profilePicture: canonicalProfilePictureUrl(baseData.profile?.profilePicture),
      firstName: name.firstName,
      lastName: name.lastName,
    },
    autoUpdate: {
      enabled: record.autoUpdateEnabled ?? false,
      requireApproval: record.autoUpdateRequireApproval ?? true,
      expiryHours: record.autoUpdateExpiryHours ?? 24,
    },
    historicalEnrichment: {
      enabled: record.historicalEnrichmentEnabled ?? false,
      minConfidence: record.historicalEnrichmentMinConfidence ?? 60,
      maxPerDay: record.historicalEnrichmentMaxPerDay ?? 50,
    },
    enabledDomains: record.enabledDomains,
    availableDomains: [...AVAILABLE_DOMAINS],
    baseCurrency: record.baseCurrency,
    displayCurrency: record.displayCurrency ?? record.baseCurrency,
    autoCreateTrips: record.autoCreateTrips ?? true,
    ...suggestionSwitchesView(record),
    ...accountPrefsView(record),
    // `parseCountryTier`, not a cast: the column is TEXT, so an unreadable
    // value reads as "no override" and the account follows the instance —
    // which is the same thing it was doing before anybody typed the bad value.
    countryThreshold: parseCountryTier(record.countryThreshold),
    homeCountry: record.homeCountry ?? null,
    settingsLevel: parseSettingsLevel(record.settingsLevel),
    // Listed after the `...baseData` spread so a stale key that somehow made
    // it into the settings JSON can never shadow the authoritative value.
    betaFeaturesEnabled: extra.betaFeaturesEnabled,
    openDataEnabled: extra.openDataEnabled,
    shareLinksEnabled: extra.shareLinksEnabled,
    calendarFeedEnabled: extra.calendarFeedEnabled,
    instanceCountryThreshold: extra.countryThreshold,
    hasCountryTracks: extra.hasCountryTracks,
    profileZone: profileZoneView(baseData),
  };
}

/**
 * Does this account have any country-day at all?
 *
 * Spec §3.4c: *"the UI must not offer it as a filter that always returns
 * nothing"*. Two of the four evidence tiers — `transited` and the `track` kind
 * behind it — can only exist once a location history has been swept, so on the
 * overwhelming majority of accounts offering them would be a control whose
 * every setting produces the identical number. That does not read as an empty
 * set; it reads as a bug.
 *
 * An existence check and NOT a count: a number would invite a client to draw
 * it, and this answers a layout question, not a statistical one. `findFirst`
 * on the `(user_id, …)` prefix of the unique key, so it costs an index probe.
 */
async function hasCountryTracks(userId: string): Promise<boolean> {
  const row = await prisma.countryDay.findFirst({ where: { userId }, select: { id: true } });
  return row !== null;
}

// GET /
router.get("/", async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const userId = req.userId!;
    const instance = await getInstanceSettings();
    const extra = {
      betaFeaturesEnabled: instance.betaFeaturesEnabled,
      // What the instance MAY do: the master "external services" switch gates it.
      openDataEnabled: throughInternet(instance, instance.openDataEnabled),
      shareLinksEnabled: instance.shareLinksEnabled,
      calendarFeedEnabled: await calendarFeedEnabled(),
      countryThreshold: instance.countryThreshold,
      hasCountryTracks: await hasCountryTracks(userId),
    };
    const existing = await prisma.userSettings.findUnique({
      where: { userId },
    });
    const nameRow = await prisma.user.findUnique({
      where: { id: userId },
      select: { username: true, firstName: true, lastName: true },
    });
    const name = {
      username: nameRow?.username ?? null,
      firstName: nameRow?.firstName ?? null,
      lastName: nameRow?.lastName ?? null,
    };

    if (!existing) {
      const created = await prisma.userSettings.create({
        data: {
          userId,
          data: defaultSettings,
          // Initialize auto-update settings with defaults
          autoUpdateEnabled: false,
          autoUpdateRequireApproval: true,
          autoUpdateExpiryHours: 24,
          // Initialize historical enrichment settings with defaults
          historicalEnrichmentEnabled: false,
          historicalEnrichmentMinConfidence: 60,
          historicalEnrichmentMaxPerDay: 50,
        },
      });
      const response = buildSettingsResponse(
        extra,
        name,
        await homeSettingsView(created.data),
        created
      );
      res.json(response);
      return;
    }

    const response = buildSettingsResponse(
      extra,
      name,
      await homeSettingsView(existing.data),
      existing
    );

    logger.info({
      operation: "get_settings_response",
      autoUpdate: response.autoUpdate,
      historicalEnrichment: response.historicalEnrichment,
    });

    res.json(response);
  } catch (error) {
    next(error);
  }
});

// PUT /profile-zone — the zone alone, merged into `display` (ADR 0002 Q1).
router.put(
  "/profile-zone",
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = profileZoneBodySchema.parse(req.body);
      res.json({ profileZone: await saveProfileZone(req.userId!, body) });
    } catch (error) {
      next(error);
    }
  }
);

// PUT /
/** One fixed-field block of the settings blob, the stored fields under the sent ones. */
function mergeFixedBlock(
  key: "display" | "units",
  stored: SettingsDataJson,
  sent: Record<string, unknown>
): Partial<SettingsDataJson> {
  const next = sent[key];
  if (next === undefined || next === null || typeof next !== "object") return {};
  const before = (stored as Record<string, unknown>)[key];
  const base = before !== null && typeof before === "object" ? before : {};
  return { [key]: { ...base, ...next } } as Partial<SettingsDataJson>;
}

router.put("/", async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const userId = req.userId!;
    // Zod strips unknown keys, so a client PUTting `betaFeaturesEnabled` here
    // never reaches the DB — the value below is always re-read from
    // AdminSettings, never taken from the request body.
    const payload = settingsSchema.parse(req.body);

    // The shared demo account cannot write the profile block. It is not a
    // preference: `profilePicture` accepts any http(s) URL and the avatar is
    // drawn in the navigation bar for every other visitor, so this PUT was a
    // second door to the picture that `/settings/profile-picture` already
    // refuses (finding C2); the name beside it greets everyone from the header.
    // The rest of the block — display, units, map colours — stays open, which
    // is why the refusal is here and not on the whole route.
    //
    // `autoUpdate` and `historicalEnrichment` are refused for the same account
    // and on the same terms (independent review, 2026-09-17, finding A4).
    // Neither is a preference: each one arms a BACKGROUND WORKER that spends
    // the instance's flight-provider quota, unattended, on an account nobody
    // owns — a visitor of a public instance could switch both on and leave the
    // operator paying for lookups over 160 seeded sample flights. The nightly
    // reseed puts them back to false (`ensureUserSettings`) and the two
    // workers skip the account outright; this is the door itself.
    const refusedForDemo =
      payload.profile !== undefined ||
      payload.autoUpdate !== undefined ||
      payload.historicalEnrichment !== undefined;
    if (refusedForDemo && (await isSharedDemoUser(userId))) {
      res.status(403).json({
        error: "DEMO_ACCOUNT_FORBIDDEN",
        message: "The demo account cannot change this. Use your own account on your own instance.",
      });
      return;
    }

    const {
      enabledDomains,
      knownDomains,
      removedDomains,
      baseCurrency,
      displayCurrency,
      autoCreateTrips,
      tripSuggestions,
      staySuggestions,
      tripRecording,
      journeySuggestions,
      travPlan,
      tripDefaults,
      cruiseSeaDays,
      liveTracking,
      railImport,
      countryThreshold,
      homeCountry,
      settingsLevel,
      ...rest
    } = payload;
    const switches = {
      ...suggestionSwitchesUpdate(
        tripSuggestions,
        staySuggestions,
        tripRecording,
        travPlan,
        journeySuggestions
      ),
      ...accountPrefsUpdate(tripDefaults, cruiseSeaDays, liveTracking, railImport),
    };
    const instance = await getInstanceSettings();
    const extra = {
      betaFeaturesEnabled: instance.betaFeaturesEnabled,
      // What the instance MAY do: the master "external services" switch gates it.
      openDataEnabled: throughInternet(instance, instance.openDataEnabled),
      shareLinksEnabled: instance.shareLinksEnabled,
      calendarFeedEnabled: await calendarFeedEnabled(),
      countryThreshold: instance.countryThreshold,
      hasCountryTracks: await hasCountryTracks(userId),
    };
    logger.info({ operation: "settings_update", userId });

    const existing = await prisma.userSettings.findUnique({
      where: { userId },
    });

    // Refuse BEFORE anything is written, names included.
    const nextDomains =
      enabledDomains === undefined
        ? undefined
        : keepUnknownDomains(enabledDomains, existing?.enabledDomains, knownDomains);
    const unconfirmed =
      nextDomains === undefined
        ? []
        : unconfirmedDomainRemovals(
            nextDomains,
            existing?.enabledDomains,
            payload as Record<string, unknown>,
            removedDomains
          );
    if (unconfirmed.length > 0) {
      res.status(409).json({
        error: "DOMAIN_REMOVAL_UNCONFIRMED",
        message: "This write would switch domains off without naming them in removedDomains.",
        domains: unconfirmed,
      });
      return;
    }

    // Extract direct fields from payload since they're not part of JSON data
    const {
      autoUpdate: _autoUpdate,
      historicalEnrichment: _historicalEnrichment,
      ...payloadWithoutDirectFields
    } = rest;

    // First and last name are columns on `User`, not settings JSON — strip them
    // out of the profile block before it is merged, or a stale copy would sit
    // in the blob and shadow the row the header actually reads (#241).
    const { firstName, lastName, ...profileForBlob } = payloadWithoutDirectFields.profile ?? {};
    if (payloadWithoutDirectFields.profile) {
      payloadWithoutDirectFields.profile = profileForBlob;
    }
    // `undefined` = not mentioned, leave alone. An empty string = cleared.
    const nameUpdate: { firstName?: string | null; lastName?: string | null } = {};
    if (firstName !== undefined) nameUpdate.firstName = firstName === "" ? null : firstName;
    if (lastName !== undefined) nameUpdate.lastName = lastName === "" ? null : lastName;
    if (Object.keys(nameUpdate).length > 0) {
      await prisma.user.update({ where: { id: userId }, data: nameUpdate });
    }

    const stored =
      typeof existing?.data === "object" && existing.data !== null
        ? (existing.data as SettingsDataJson)
        : {};
    const merged: SettingsDataJson = {
      ...defaultSettings,
      ...stored,
      ...payloadWithoutDirectFields,
      // `display` and `units` are fixed sets of fields, merged field by field: a
      // PUT naming only `display.dateFormat` replaced the whole block and wiped
      // the profile zone (beta.28 UAT). The web always sends the full block, so
      // only API clients such as the Companion met it. Blocks keyed by data
      // (colour maps and the like) keep their replace semantics, because there
      // an omitted key is how an entry is removed.
      ...mergeFixedBlock("display", stored, payloadWithoutDirectFields),
      ...mergeFixedBlock("units", stored, payloadWithoutDirectFields),
    };

    const updateData: UserSettingsUpdateData = {
      data: merged as Prisma.InputJsonValue,
      ...switches,
    };

    // Handle auto-update settings
    if (payload.autoUpdate) {
      logger.info({
        operation: "updating_auto_update_settings",
        autoUpdate: payload.autoUpdate,
      });
      // Always update enabled, even if false (use 'in' operator to check if property exists)
      if ("enabled" in payload.autoUpdate) {
        updateData.autoUpdateEnabled = payload.autoUpdate.enabled;
        logger.info(
          `Setting autoUpdateEnabled to: ${payload.autoUpdate.enabled} (type: ${typeof payload.autoUpdate.enabled})`
        );
      }
      if ("requireApproval" in payload.autoUpdate) {
        updateData.autoUpdateRequireApproval = payload.autoUpdate.requireApproval;
      }
      if (payload.autoUpdate.expiryHours !== undefined) {
        updateData.autoUpdateExpiryHours = payload.autoUpdate.expiryHours;
      }
    } else if (existing) {
      // Preserve existing auto-update settings if not in payload
      updateData.autoUpdateEnabled = existing.autoUpdateEnabled;
      updateData.autoUpdateRequireApproval = existing.autoUpdateRequireApproval;
      updateData.autoUpdateExpiryHours = existing.autoUpdateExpiryHours;
    }

    // Historical enrichment settings
    if (payload.historicalEnrichment) {
      logger.info({
        operation: "updating_historical_enrichment_settings",
        historicalEnrichment: payload.historicalEnrichment,
      });
      // Always update enabled, even if false (use 'in' operator to check if property exists)
      if ("enabled" in payload.historicalEnrichment) {
        updateData.historicalEnrichmentEnabled = payload.historicalEnrichment.enabled;
        logger.info(
          `Setting historicalEnrichmentEnabled to: ${payload.historicalEnrichment.enabled} (type: ${typeof payload.historicalEnrichment.enabled})`
        );
      }
      if (payload.historicalEnrichment.minConfidence !== undefined) {
        updateData.historicalEnrichmentMinConfidence = payload.historicalEnrichment.minConfidence;
      }
      if (payload.historicalEnrichment.maxPerDay !== undefined) {
        updateData.historicalEnrichmentMaxPerDay = payload.historicalEnrichment.maxPerDay;
      }
    } else if (existing) {
      // Preserve existing historical enrichment settings if not in payload
      updateData.historicalEnrichmentEnabled = existing.historicalEnrichmentEnabled;
      updateData.historicalEnrichmentMinConfidence = existing.historicalEnrichmentMinConfidence;
      updateData.historicalEnrichmentMaxPerDay = existing.historicalEnrichmentMaxPerDay;
    }

    // Handle enabled domains (multi-domain foundation)
    if (nextDomains !== undefined) updateData.enabledDomains = nextDomains;

    // Handle base currency (lodging-domain aggregation currency)
    if (baseCurrency !== undefined) {
      updateData.baseCurrency = baseCurrency;
    }

    if (displayCurrency !== undefined) updateData.displayCurrency = displayCurrency;

    // Handle silent trip auto-creation (column-backed; absent = leave alone)
    if (autoCreateTrips !== undefined) {
      updateData.autoCreateTrips = autoCreateTrips;
    }

    // Country-counting threshold. `undefined` = not mentioned, leave the choice
    // alone; an explicit `null` = clear the override and follow the instance
    // again. Collapsing the two would make "back to default" impossible to say.
    if (countryThreshold !== undefined) {
      updateData.countryThreshold = countryThreshold;
    }

    // Home country: `undefined` leaves it alone, `null` clears it.
    if (homeCountry !== undefined) {
      updateData.homeCountry = homeCountry;
    }
    if (settingsLevel !== undefined) {
      updateData.settingsLevel = settingsLevel;
    }

    const saved = await prisma.$transaction(async (tx) => {
      const row = await tx.userSettings.upsert({
        where: { userId },
        update: updateData,
        create: {
          userId,
          data: merged as Prisma.InputJsonValue,
          // Initialize auto-update settings with defaults
          autoUpdateEnabled: payload.autoUpdate?.enabled ?? false,
          autoUpdateRequireApproval: payload.autoUpdate?.requireApproval ?? true,
          historicalEnrichmentEnabled: payload.historicalEnrichment?.enabled ?? false,
          historicalEnrichmentMinConfidence: payload.historicalEnrichment?.minConfidence ?? 60,
          historicalEnrichmentMaxPerDay: payload.historicalEnrichment?.maxPerDay ?? 50,
          autoUpdateExpiryHours: payload.autoUpdate?.expiryHours ?? 24,
          enabledDomains: enabledDomains ?? ["flight"],
          baseCurrency: baseCurrency ?? "EUR",
          displayCurrency: displayCurrency ?? null,
          autoCreateTrips: autoCreateTrips ?? true,
          ...switches,
          // null on a fresh row means "follow the instance", which is what an
          // account that has never opened the setting should do.
          countryThreshold: countryThreshold ?? null,
          homeCountry: homeCountry ?? null,
          // Absent = the column default, `standard`: a fresh account starts simple.
          ...(settingsLevel !== undefined && { settingsLevel }),
        },
      });
      // ADR 0004: a changed home zone is dated so it never re-cuts the past; one
      // transaction, so a failed record leaves the old setting in place.
      const savedZone = profileZoneFromSettings(row.data);
      if (savedZone.source === "profile") await recordHomeZoneIn(tx, userId, savedZone.zone);
      return row;
    });

    logger.info({
      operation: "saved_settings",
      autoUpdateEnabled: saved.autoUpdateEnabled,
      historicalEnrichmentEnabled: saved.historicalEnrichmentEnabled,
    });

    // Return response with autoUpdate and historicalEnrichment settings included
    const savedName = await prisma.user.findUnique({
      where: { id: userId },
      select: { username: true, firstName: true, lastName: true },
    });
    const response = buildSettingsResponse(
      extra,
      {
        username: savedName?.username ?? null,
        firstName: savedName?.firstName ?? null,
        lastName: savedName?.lastName ?? null,
      },
      await homeSettingsView(saved.data),
      saved
    );
    res.json(response);
  } catch (error) {
    next(error);
  }
});

export default router;
