/**
 * What the "Quellen & Automatik" board reads, in one pass over STORED state: each
 * source's last written status, the readiness evaluation, the switches and the
 * calendar evidence cache's verdict. Nothing here opens a connection, reads a
 * calendar or runs the suggestion engine (spec 2026-12-04, phase 2).
 *
 * Each group settles on its own: a group that fails to load is `{ ok: false }`, and
 * its cards say "unknown" — never "nothing set up".
 */
import type { CheckId } from "../../shared/readinessCatalogue";
import { prisma } from "../../db";
import logger from "../../utils/logger";
import { isSharedDemoUser } from "../../utils/sharedDemo";
import { CALENDAR_SERVICE_ID, listSources } from "../calendar/sources";
import { calendarGeocodeState, type CalendarGeocodeStatus } from "../calendar/geocodeConsent";
import { egressBlock, type EgressBlock } from "../externalServices/egress";
import { buildAccountView, instanceProvides } from "../externalServices/accountView";
import { loadAdminState } from "../externalServices/adminView";
import { getService } from "../externalServices/catalogue";
import { mayUseGlobalPhotoLibrary } from "../photoSource/globalLibraryGrant";
import type { LastTest } from "../externalServices/types";
import { getLocationProvider } from "../locationProvider/provider";
import { buildStatus } from "../mailIntake/sourceSettings";
import { pendingCounts } from "../places/brandRules";
import { PLUGIN_SERVICE_ID, listPlugins } from "../plugins/registry";
import { evaluateChecks } from "../readiness/evaluate";
import { applicableCalendarRules } from "../readiness/sourceFacts";
import { loadReadinessContext } from "../readiness/context";
import type { CheckStatus } from "../readiness/types";
import {
  readPurposes,
  readSuggestionSwitches,
  type TripSuggestionPurposes,
} from "../settings/suggestionSwitches";
import { holdsTravTrackData, travTrackInstanceOn } from "../travtrack/availability";
import { workSetupOf } from "../tripSuggestions/purposeEvidence";

export type Read<T> = { ok: true; value: T } | { ok: false };

export const PHOTO_SERVICES = ["immich", "photoprism"] as const;

export interface SourcesFacts {
  demo: boolean;
  isAdmin: boolean;
  calendar: Read<{
    sources: Array<{
      enabled: boolean;
      lastStatus: string | null;
      lastErrorCode: string | null;
      lastCheckedAt: Date | null;
    }>;
    blocked: EgressBlock | null;
    /** The geocoder's consent state; absent when it could not be read. */
    geocodeStatus?: CalendarGeocodeStatus;
  }>;
  calendarRules: Read<number>;
  mail: Read<{
    off: string | null;
    source: {
      enabled: boolean;
      host: string;
      authservId: string | null;
      lastError: string | null;
      lastErrorAt: Date | null;
      lastOkAt: Date | null;
    } | null;
    address: boolean;
    senderDomains: number;
    languages: string[];
  }>;
  plugins: Read<{
    plugins: Array<{
      enabled: boolean;
      lastOutcome: string | null;
      lastCalledAt: Date | null;
      lastErrorAt: Date | null;
    }>;
    blocked: EgressBlock | null;
  }>;
  photos: Read<{
    connected: Array<{ id: string; lastTest: LastTest | null }>;
    allBlocked: boolean;
    /** The instance holds a photo library this account may not use (no grant, not an admin). */
    notLent: boolean;
  }>;
  /** `failed`: the check itself could not run (its facts did not load). */
  readiness: Read<
    ReadonlyMap<CheckId, { status: CheckStatus; count: number | null; failed: boolean }>
  >;
  workSetup: Read<Awaited<ReturnType<typeof workSetupOf>>>;
  chains: Read<{ rules: number; pending: number }>;
  switches: Read<{
    trips: boolean;
    tripPurposes: TripSuggestionPurposes;
    stays: boolean;
    journeySuggestions: boolean;
  }>;
  location: Read<{ travTrackHeld: boolean; locationSourceHeld: boolean }>;
}

async function read<T>(group: string, load: () => Promise<T>): Promise<Read<T>> {
  try {
    return { ok: true, value: await load() };
  } catch (error) {
    logger.error(
      { group, error: error instanceof Error ? error.message : String(error) },
      "sources overview: a fact group failed to load; its cards show as unknown"
    );
    return { ok: false };
  }
}

async function loadCalendar(userId: string): Promise<ReadValue<"calendar">> {
  const [rows, blocked, geocode] = await Promise.all([
    listSources(userId),
    egressBlock(CALENDAR_SERVICE_ID),
    calendarGeocodeState(userId),
  ]);
  return {
    sources: rows.map((r) => ({
      enabled: r.enabled,
      lastStatus: r.lastStatus,
      lastErrorCode: r.lastErrorCode,
      lastCheckedAt: r.lastCheckedAt,
    })),
    blocked,
    geocodeStatus: geocode.status,
  };
}

async function loadMail(userId: string): Promise<ReadValue<"mail">> {
  const status = await buildStatus(userId);
  const source = await prisma.mailIntakeSource.findUnique({
    where: { userId },
    select: {
      enabled: true,
      host: true,
      authservId: true,
      lastError: true,
      lastErrorAt: true,
      lastOkAt: true,
    },
  });
  const languages = Object.entries(status.prefilterDefaults.keywords)
    .filter(([, words]) => words.length > 0)
    .map(([lang]) => lang.toUpperCase());
  return {
    off: status.off,
    source,
    address: status.address !== null,
    senderDomains: status.prefilterDefaults.senderDomains.length,
    languages,
  };
}

async function loadPlugins(userId: string): Promise<ReadValue<"plugins">> {
  const [rows, blocked] = await Promise.all([listPlugins(userId), egressBlock(PLUGIN_SERVICE_ID)]);
  return {
    plugins: rows.map((p) => ({
      enabled: p.enabled,
      lastOutcome: p.lastOutcome,
      lastCalledAt: p.lastCalledAt,
      lastErrorAt: p.lastErrorAt,
    })),
    blocked,
  };
}

async function loadPhotos(userId: string): Promise<ReadValue<"photos">> {
  const view = await buildAccountView(userId);
  const isPhoto = (id: string): boolean => (PHOTO_SERVICES as readonly string[]).includes(id);
  // "instance": the admin's library, counted only where effectiveSource already honours the
  // account's grant (allowGlobalPhotoLibrary) or admin status.
  const connected = view.connections
    .filter((c) => isPhoto(c.id) && !c.accountDisabled)
    .filter((c) => c.effectiveSource === "account" || c.effectiveSource === "instance")
    .map((c) => ({ id: c.id, lastTest: c.lastTest }));
  let notLent = false;
  if (connected.length === 0 && !(await mayUseGlobalPhotoLibrary(userId))) {
    const state = await loadAdminState();
    notLent = view.connections.some((c) => {
      const service = getService(c.id);
      return (
        isPhoto(c.id) &&
        !c.accountDisabled &&
        !c.configured &&
        !!service &&
        instanceProvides(service, state)
      );
    });
  }
  return {
    connected,
    allBlocked: view.blocked.filter((b) => isPhoto(b.id)).length === PHOTO_SERVICES.length,
    notLent,
  };
}

async function loadReadiness(userId: string, isAdmin: boolean): Promise<ReadValue<"readiness">> {
  const evaluated = evaluateChecks(await loadReadinessContext(userId, isAdmin));
  return new Map(
    [...evaluated].map(([id, e]) => [
      id,
      { status: e.status, count: e.count, failed: e.failure !== null },
    ])
  );
}

async function loadChains(userId: string): Promise<ReadValue<"chains">> {
  const [rules, pending] = await Promise.all([
    prisma.placeListBrandRule.count({ where: { userId } }),
    pendingCounts(userId),
  ]);
  return { rules, pending: Object.values(pending).reduce((sum, n) => sum + n, 0) };
}

async function loadSwitches(userId: string): Promise<ReadValue<"switches">> {
  const s = await readSuggestionSwitches(userId);
  return {
    trips: s.tripSuggestionsEnabled,
    tripPurposes: readPurposes(s.tripSuggestionPurposes),
    stays: s.staySuggestionsEnabled,
    journeySuggestions: s.journeySuggestionsEnabled,
  };
}

/** The web's `travTrackHeld` / `locationSourceHeld` (`useSectionConditions.ts`), server-side. */
async function loadLocation(userId: string): Promise<ReadValue<"location">> {
  const [instanceOn, hasData, provider, dawarich] = await Promise.all([
    travTrackInstanceOn(),
    holdsTravTrackData(userId),
    getLocationProvider(userId),
    prisma.userSettings.findUnique({ where: { userId }, select: { dawarichBaseUrl: true } }),
  ]);
  const travTrackHeld = instanceOn || hasData;
  const dawarichHeld = provider.kind === "dawarich" || Boolean(dawarich?.dawarichBaseUrl);
  return { travTrackHeld, locationSourceHeld: travTrackHeld || dawarichHeld };
}

type ReadValue<K extends keyof SourcesFacts> = SourcesFacts[K] extends Read<infer T> ? T : never;

export async function loadSourcesFacts(userId: string, isAdmin: boolean): Promise<SourcesFacts> {
  const [demo, calendar, calendarRules, mail, plugins, photos, readiness, workSetup] =
    await Promise.all([
      isSharedDemoUser(userId),
      read("calendar", () => loadCalendar(userId)),
      read("calendarRules", () =>
        prisma.calendarRule.count({ where: applicableCalendarRules(userId) })
      ),
      read("mail", () => loadMail(userId)),
      read("plugins", () => loadPlugins(userId)),
      read("photos", () => loadPhotos(userId)),
      read("readiness", () => loadReadiness(userId, isAdmin)),
      read("workSetup", () => workSetupOf(userId)),
    ]);
  const [chains, switches, location] = await Promise.all([
    read("chains", () => loadChains(userId)),
    read("switches", () => loadSwitches(userId)),
    read("location", () => loadLocation(userId)),
  ]);
  return {
    demo,
    isAdmin,
    calendar,
    calendarRules,
    mail,
    plugins,
    photos,
    readiness,
    workSetup,
    chains,
    switches,
    location,
  };
}
