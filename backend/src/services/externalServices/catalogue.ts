/**
 * The external-services catalogue — ONE source of truth (forgejo#392).
 *
 * Every outbound service TravStats talks to is listed here: what level it is
 * configured at, which stored column carries each of its fields, which switch
 * is its `enabled`, and which environment variable can stand in. The admin and
 * account routes, the resolver policy and the completeness test
 * (`__tests__/catalogue.test.ts`) all read this list. Copy (names, purpose,
 * the info rows) lives in the frontend locale files under
 * `externalServices:services.<id>.*` — the API never carries prose.
 */
import { FX_FALLBACK_IDS, FX_SOURCE_IDS } from "../fx/fxSources";
import type {
  CategoryId,
  EnabledBinding,
  FieldDef,
  FieldKind,
  FieldStore,
  ServiceDef,
} from "./types";

const admin = (
  key: string,
  kind: FieldKind,
  column: string,
  expert = false,
  options?: readonly string[]
): FieldDef => ({ key, kind, expert, store: "admin", column, ...(options ? { options } : {}) });

const user = (key: string, kind: FieldKind, column: string, expert = false): FieldDef => ({
  key,
  kind,
  expert,
  store: "user",
  column,
});

const other = (
  store: FieldStore,
  key: string,
  kind: FieldKind,
  column: string,
  expert = false
): FieldDef => ({ key, kind, expert, store, column });

const POLICY: EnabledBinding = { kind: "policy" };

function svc(
  def: Partial<ServiceDef> & Pick<ServiceDef, "id" | "category" | "level" | "credential">
): ServiceDef {
  return {
    recommended: null,
    keyless: false,
    alwaysOn: false,
    getKeyUrl: null,
    enabled: POLICY,
    fields: [],
    accountFields: [],
    requiredFields: [],
    ...def,
  };
}

const TESTERS = new Set([
  "airlabs",
  "aviationstack",
  "aerodatabox",
  "openrouteservice",
  "graphhopper",
]);

/** A flight/routing provider with one key that an account may also bring. */
function keyService(
  id: string,
  category: CategoryId,
  provider: string,
  adminColumn: string,
  userColumn: string,
  getKeyUrl: string,
  extra: Partial<ServiceDef> = {}
): ServiceDef {
  const { fields: extraFields = [], ...rest } = extra;
  return svc({
    id,
    category,
    level: "instanceAndAccount",
    credential: "key",
    resolverProvider: provider,
    getKeyUrl,
    fields: [admin("apiKey", "secret", adminColumn), ...extraFields],
    accountFields: [user("apiKey", "secret", userColumn)],
    requiredFields: ["apiKey"],
    ...(TESTERS.has(id) ? { tester: id as ServiceDef["tester"] } : {}),
    ...rest,
  });
}

export const SERVICES: readonly ServiceDef[] = [
  // ---- flight ------------------------------------------------------------
  keyService(
    "airlabs",
    "flight",
    "airlabs",
    "globalAirlabsApiKey",
    "airlabsApiKey",
    "https://airlabs.co/",
    { recommended: "free", quotaProvider: "airlabs" }
  ),
  keyService(
    "aviationstack",
    "flight",
    "aviationstack",
    "globalAviationstackApiKey",
    "aviationstackApiKey",
    "https://aviationstack.com/",
    {
      quotaProvider: "aviationstack",
      fields: [admin("dailyBudget", "number", "aviationstackDailyBudget")],
    }
  ),
  keyService(
    "aerodatabox",
    "flight",
    "aerodatabox",
    "globalAerodataboxApiKey",
    "aerodataboxApiKey",
    "https://rapidapi.com/aedbx-aedbx/api/aerodatabox",
    { recommended: "free", quotaProvider: "aerodatabox" }
  ),
  // Instance-only: its budget guard covers only the instance key (spec invariant 7).
  svc({
    id: "aeroapi",
    category: "flight",
    level: "instance",
    credential: "key",
    recommended: "freeCredit",
    resolverProvider: "aeroapi",
    getKeyUrl: "https://www.flightaware.com/aeroapi/portal/",
    fields: [
      admin("apiKey", "secret", "globalAeroapiApiKey"),
      admin("tier", "select", "aeroapiTier", false, ["personal", "personal_feeder", "custom"]),
      admin("monthlyLimitUsd", "number", "aeroapiCustomBudgetUsd"),
      admin("tracksEnabled", "switch", "aeroapiTracksEnabled"),
    ],
    requiredFields: ["apiKey"],
    tester: "aeroapi",
  }),
  svc({
    id: "opensky",
    category: "flight",
    level: "instanceAndAccount",
    credential: "oauthClient",
    recommended: "free",
    getKeyUrl: "https://opensky-network.org/",
    // The legacy username / password login is no longer a field (settings v3 S6):
    // OpenSky stopped accepting basic authentication on 2026-03-18. The columns and
    // the legacy routes stay until the Companion version that stops sending them is named.
    fields: [
      admin("clientId", "secret", "globalOpenskyClientId"),
      admin("clientSecret", "secret", "globalOpenskyClientSecret"),
    ],
    accountFields: [
      user("clientId", "secret", "openskyClientId"),
      user("clientSecret", "secret", "openskyClientSecret"),
    ],
    requiredFields: ["clientId", "clientSecret"],
    tester: "opensky",
    quotaProvider: "opensky",
  }),
  svc({
    id: "adsblol",
    category: "flight",
    level: "instanceAndAccount",
    credential: "none",
    keyless: true,
    recommended: "free",
    resolverProvider: "adsblol",
    enabled: { kind: "adminColumns", columns: ["adsbLolEnabled"] },
    fields: [admin("apiKey", "secret", "globalAdsblolApiKey")],
    accountFields: [user("apiKey", "secret", "adsblolApiKey")],
    tester: "adsblol",
    quotaProvider: "adsblol",
  }),
  // airplanes.live (forgejo#408): keyless community feed, non-commercial, ~1 request/s.
  // Off until the admin switches it on; no key fields because there is no key.
  svc({
    id: "airplaneslive",
    category: "flight",
    level: "instance",
    credential: "none",
    keyless: true,
    enabled: { kind: "adminColumns", columns: ["airplanesLiveEnabled"] },
    tester: "airplaneslive",
    quotaProvider: "airplaneslive",
  }),
  svc({
    id: "adsbx",
    category: "flight",
    level: "instanceAndAccount",
    credential: "key",
    resolverProvider: "adsbx",
    getKeyUrl: "https://rapidapi.com/adsbx/api/adsbexchange-com1",
    fields: [admin("apiKey", "secret", "globalAdsbxApiKey")],
    accountFields: [user("apiKey", "secret", "adsbxApiKey")],
    requiredFields: ["apiKey"],
    tester: "adsbx",
    quotaProvider: "adsbx",
  }),
  // The user's OWN tar1090/readsb receiver (forgejo#408 phase 3). Off until an
  // address is saved: it is the user's own service, never a default.
  svc({
    id: "tar1090",
    category: "flight",
    level: "instanceAndAccount",
    credential: "url",
    fields: [admin("baseUrl", "url", "globalTar1090BaseUrl")],
    accountFields: [user("baseUrl", "url", "tar1090BaseUrl")],
    requiredFields: ["baseUrl"],
  }),
  svc({
    id: "aisstream",
    category: "mapsRoutes",
    level: "instance",
    credential: "key",
    getKeyUrl: "https://aisstream.io/apikeys",
    fields: [admin("apiKey", "secret", "globalAisstreamApiKey")],
    requiredFields: ["apiKey"],
  }),

  // ---- maps & routes -------------------------------------------------------
  keyService(
    "openrouteservice",
    "mapsRoutes",
    "openrouteservice",
    "globalOpenrouteserviceApiKey",
    "openrouteserviceApiKey",
    "https://openrouteservice.org/dev/#/signup",
    { recommended: "free" }
  ),
  keyService(
    "graphhopper",
    "mapsRoutes",
    "graphhopper",
    "globalGraphhopperApiKey",
    "graphhopperApiKey",
    "https://www.graphhopper.com/dashboard/"
  ),
  svc({
    id: "railTimetables",
    category: "mapsRoutes",
    level: "instance",
    credential: "none",
    keyless: true,
    recommended: "free",
    // Expert switches under the master internet switch (settings v3, owner 2026-11-12).
    enabled: { kind: "adminColumns", columns: ["railTransitousEnabled", "railDbRestEnabled"] },
    fields: [
      admin("transitous", "switch", "railTransitousEnabled"),
      admin("dbRest", "switch", "railDbRestEnabled"),
      admin("contact", "text", "railLookupContact", true),
    ],
  }),
  svc({
    id: "googlePlaces",
    category: "mapsRoutes",
    // An account may bring its own key (settings v3); lookups made for that account use it first.
    level: "instanceAndAccount",
    credential: "key",
    resolverProvider: "googlePlaces",
    getKeyUrl: "https://console.cloud.google.com/google/maps-apis",
    fields: [admin("apiKey", "secret", "globalGooglePlacesApiKey")],
    accountFields: [user("apiKey", "secret", "googlePlacesApiKey")],
    requiredFields: ["apiKey"],
    tester: "googlePlaces",
  }),
  svc({
    id: "geocoder",
    category: "mapsRoutes",
    level: "instance",
    credential: "url",
    keyless: true,
    // Every place and address entry, the lodging coordinates and the map pick run
    // on it, through ~40 call sites that answer "no result" on failure. A silent
    // "off" would read as "nothing found" everywhere. An admin who must not use
    // the public servers points the two URLs at their own (expert fields).
    alwaysOn: true,
    recommended: "free",
    fields: [
      admin("photonUrl", "url", "photonUrl", true),
      admin("nominatimUrl", "url", "nominatimUrl", true),
      admin("ownGeoUrl", "url", "ownGeoUrl", true),
    ],
  }),
  svc({
    id: "selfHostedRouting",
    category: "mapsRoutes",
    level: "instance",
    credential: "url",
    keyless: true,
    fields: [
      admin("osrmUrl", "url", "routingCustomUrl", true),
      admin("railRoutingUrl", "url", "railRoutingUrl", true),
    ],
  }),

  // The public FOSSGIS OSRM (routing.openstreetmap.de), the last resort when NO
  // routing provider is configured. A public router sees the stage endpoints, so
  // it is never used silently: each account confirms it ("Einmal / Immer
  // erlauben"), and the switch here is the admin's gate. Public infrastructure,
  // so on until switched off (owner, 2026-11-27).
  svc({
    id: "publicRouting",
    category: "mapsRoutes",
    level: "instance",
    credential: "url",
    keyless: true,
  }),

  // Map matching of sparse TravTrack road stretches (rc46 extras C2) through a
  // router the admin runs — Valhalla or GraphHopper, usually on the LAN. Off by
  // default and nothing is preconfigured: the stretch's own points leave the
  // server (privacy zones cut out first), and each account confirms each target.
  svc({
    id: "mapMatching",
    category: "mapsRoutes",
    level: "instance",
    credential: "url",
    enabled: { kind: "adminColumns", columns: ["mapMatchingEnabled"] },
    fields: [
      admin("url", "url", "mapMatchingUrl", true),
      admin("engine", "select", "mapMatchingEngine", false, ["valhalla", "graphhopper"]),
    ],
    requiredFields: ["url"],
  }),

  // ---- photos & location ----------------------------------------------------
  svc({
    id: "immich",
    category: "photosLocation",
    level: "instanceAndAccount",
    credential: "urlKey",
    connection: true,
    recommended: "free",
    fields: [
      admin("baseUrl", "url", "globalImmichBaseUrl"),
      admin("apiKey", "secret", "globalImmichApiKey"),
    ],
    accountFields: [
      user("baseUrl", "url", "immichBaseUrl"),
      user("apiKey", "secret", "immichApiKey"),
    ],
    requiredFields: ["baseUrl", "apiKey"],
    tester: "immich",
  }),
  svc({
    id: "photoprism",
    category: "photosLocation",
    level: "instanceAndAccount",
    credential: "urlKey",
    connection: true,
    fields: [
      admin("baseUrl", "url", "globalPhotoprismBaseUrl"),
      admin("token", "secret", "globalPhotoprismToken"),
    ],
    accountFields: [
      user("baseUrl", "url", "photoprismBaseUrl"),
      user("token", "secret", "photoprismToken"),
    ],
    requiredFields: ["baseUrl", "token"],
    tester: "photoprism",
  }),
  svc({
    id: "dawarich",
    category: "photosLocation",
    level: "instanceAndAccount",
    credential: "urlKey",
    connection: true,
    adminRow: false,
    fields: [
      admin("baseUrl", "url", "globalDawarichBaseUrl"),
      admin("apiKey", "secret", "globalDawarichApiKey"),
    ],
    accountFields: [
      user("baseUrl", "url", "dawarichBaseUrl"),
      user("apiKey", "secret", "dawarichApiKey"),
    ],
    requiredFields: ["baseUrl", "apiKey"],
    tester: "dawarich",
  }),
  svc({
    id: "strava",
    category: "photosLocation",
    level: "instanceAndAccount",
    credential: "oauthClient",
    connection: true,
    getKeyUrl: "https://www.strava.com/settings/api",
    fields: [
      admin("clientId", "text", "stravaClientId"),
      admin("clientSecret", "secret", "stravaClientSecret"),
    ],
    requiredFields: ["clientId", "clientSecret"],
  }),

  // ---- personal sources (spec 2026-11-23-plugins-and-calendar.md) -------------
  // Account-level and personal data: nothing is read until an account adds a
  // source, and the admin's switch (the policy) turns the feature off for the
  // whole instance — the kill switch. Both stay under the internet master switch.
  svc({
    id: "calendar",
    category: "personal",
    level: "account",
    credential: "urlKey",
  }),
  // A plugin row is a connection like Immich's: an account names its own endpoints.
  svc({
    id: "suggestionPlugins",
    category: "personal",
    level: "account",
    credential: "urlKey",
  }),

  // ---- AI --------------------------------------------------------------------
  svc({
    id: "ollama",
    category: "ai",
    level: "instance",
    credential: "url",
    recommended: "free",
    ai: { kind: "ollama" },
    fields: [
      admin("url", "url", "ollamaUrl", true),
      admin("model", "text", "ollamaModel", true),
      admin("visionModel", "text", "ollamaVisionModel", true),
      admin("remoteOptIn", "switch", "llmOllamaOptIn"),
    ],
    requiredFields: ["url"],
    tester: "ollama",
  }),
  svc({
    id: "openai",
    category: "ai",
    // An account may bring its own key (settings v3 S5b), like Gemini.
    level: "instanceAndAccount",
    credential: "key",
    resolverProvider: "openai",
    getKeyUrl: "https://platform.openai.com/api-keys",
    ai: { kind: "openai" },
    enabled: { kind: "adminColumns", columns: ["llmOpenaiOptIn"] },
    fields: [
      admin("apiKey", "secret", "llmOpenaiApiKey"),
      admin("model", "text", "llmOpenaiModel", true),
    ],
    accountFields: [user("apiKey", "secret", "openaiApiKey")],
    requiredFields: ["apiKey"],
    tester: "llmCloud",
  }),
  svc({
    id: "anthropic",
    category: "ai",
    level: "instanceAndAccount",
    credential: "key",
    // The resolver names Anthropic "claude".
    resolverProvider: "claude",
    getKeyUrl: "https://console.anthropic.com/settings/keys",
    ai: { kind: "anthropic" },
    enabled: { kind: "adminColumns", columns: ["llmAnthropicOptIn"] },
    fields: [
      admin("apiKey", "secret", "llmAnthropicApiKey"),
      admin("model", "text", "llmAnthropicModel", true),
    ],
    accountFields: [user("apiKey", "secret", "claudeApiKey")],
    requiredFields: ["apiKey"],
    tester: "llmCloud",
  }),
  svc({
    id: "gemini",
    category: "ai",
    // An account may bring its own key (settings v3); the instance's consent
    // switch below still decides whether the slot exists at all.
    level: "instanceAndAccount",
    credential: "key",
    resolverProvider: "gemini",
    getKeyUrl: "https://aistudio.google.com/app/apikey",
    ai: { kind: "google" },
    enabled: { kind: "adminColumns", columns: ["llmGoogleOptIn"] },
    fields: [
      admin("apiKey", "secret", "llmGoogleApiKey"),
      admin("model", "text", "llmGoogleModel", true),
    ],
    accountFields: [user("apiKey", "secret", "googleApiKey")],
    requiredFields: ["apiKey"],
    tester: "llmCloud",
  }),
  svc({
    id: "customLlm",
    category: "ai",
    level: "instance",
    credential: "urlKey",
    ai: { kind: "custom" },
    enabled: { kind: "adminColumns", columns: ["llmCustomOptIn"] },
    fields: [
      admin("baseUrl", "url", "openaiCompatBaseUrl", true),
      admin("model", "text", "openaiCompatModel", true),
      admin("apiKey", "secret", "openaiCompatApiKey"),
    ],
    requiredFields: ["baseUrl", "model"],
    tester: "llmCloud",
  }),
  // "KI fragen" for an ambiguous inbox suggestion (forgejo#439 phase 2). A use of
  // whichever model the chain above resolves to, not a provider of its own — so
  // no `ai` kind. Off by default: candidate names, a distance, a dwell and a day
  // leave the server, and for a cloud model they leave the LAN. Each account
  // also confirms each target before its first request (`useConsent.ts`).
  svc({
    id: "aiSuggestionHelp",
    category: "ai",
    level: "instance",
    credential: "none",
    keyless: true,
    enabled: { kind: "adminColumns", columns: ["aiSuggestionHelpEnabled"] },
  }),

  // Public Overpass infrastructure (overpass.kumi.systems), on by default.
  // Its own policy switch and the internet master gate are enforced by fetchOverpass.
  svc({
    id: "overpassFallback",
    category: "openData",
    level: "instance",
    credential: "none",
    keyless: true,
    fields: [admin("overpassFallbackUrls", "text", "overpassFallbackUrls", true)],
  }),
  // ---- open data & logos ---------------------------------------------------------
  svc({
    id: "openData",
    category: "openData",
    level: "instance",
    credential: "none",
    keyless: true,
    recommended: "free",
    enabled: { kind: "adminColumns", columns: ["openDataEnabled"] },
    fields: [admin("marketOverpassUrl", "url", "marketOverpassUrl", true)],
  }),
  svc({
    // Two outbound hosts, one switch: the airport-data.com lookup of an unknown
    // airport code and the OurAirports CSV (lookup index and catalogue seeding).
    // Only an airport code leaves the server. On by default, like the services
    // it replaced silently before (forgejo#392): an instance that never opened
    // the page keeps resolving unknown airports; an admin can switch it off.
    id: "airportData",
    category: "openData",
    level: "instance",
    credential: "none",
    keyless: true,
  }),
  svc({
    // The vessel resolver's public source (2026-11-22): Wikidata's ship items,
    // read for a ship's MMSI and IMO (`services/vessel/wikidataVessel.ts`).
    // Public data the ferry and cruise AIS track needs, so on by default under
    // the master internet switch. Only a ship's name or IMO number leaves the
    // server, never a journey or an account.
    id: "vesselData",
    category: "openData",
    level: "instance",
    credential: "none",
    keyless: true,
  }),
  svc({
    id: "logos",
    category: "openData",
    level: "instance",
    credential: "key",
    keyless: true,
    recommended: "free",
    resolverProvider: "logostream",
    fields: [
      admin("apiKey", "secret", "globalLogostreamApiKey"),
      admin("operatorLogos", "switch", "operatorLogosOpenDataEnabled"),
    ],
    tester: "logostream",
  }),
  svc({
    id: "fx",
    category: "openData",
    level: "instance",
    credential: "none",
    keyless: true,
    // The ECB lookup (Frankfurter) is what every stay and cost total converts
    // through; only a currency code and a date leave the server. What an admin may
    // decide is the public CDN fallback for currencies the ECB does not publish,
    // and that stays its own (expert) switch under the master internet switch.
    alwaysOn: true,
    recommended: "free",
    fields: [
      admin("primarySource", "select", "fxPrimarySource", false, [...FX_SOURCE_IDS]),
      admin("primaryUrl", "url", "fxPrimaryCustomUrl"),
      admin("fallbackSource", "select", "fxFallbackSource", false, [...FX_FALLBACK_IDS]),
      admin("fallbackUrl", "url", "fxFallbackCustomUrl"),
      admin("cdnFallback", "switch", "fxCdnFallbackEnabled"),
    ],
  }),

  // ---- sync & mail -------------------------------------------------------------------
  svc({
    id: "webdav",
    category: "syncMail",
    level: "instanceAndAccount",
    credential: "urlKey",
    connection: true,
    recommended: "free",
    // Off stops the account syncs AND the instance backups (the latter through
    // `getWebDAVSettings().enabled`); the column below is only the instance backup switch.
    fields: [
      admin("backupSync", "switch", "webdavSyncEnabled"),
      admin("url", "url", "webdavUrl"),
      admin("username", "text", "webdavUsername"),
      admin("password", "secret", "webdavPasswordEncrypted"),
      admin("backupPath", "text", "webdavBackupPath", true),
    ],
    requiredFields: ["url", "username", "password"],
    tester: "webdav",
  }),
  // Booking mails read from a mailbox over IMAP (forgejo#313). Instance level: the admin
  // switches it off for everyone; each mailbox (a user's folder, the instance mailbox
  // behind the forwarding addresses) has its own credentials and its own off-by-default
  // switch on its row, so there is no catalogue field to hold them.
  svc({
    id: "mailIntake",
    category: "syncMail",
    level: "instance",
    credential: "none",
  }),
  svc({
    id: "smtp",
    category: "syncMail",
    level: "instance",
    credential: "smtp",
    recommended: "free",
    enabled: { kind: "smtp" },
    fields: [
      other("smtp", "host", "text", "host"),
      other("smtp", "port", "number", "port", true),
      other("smtp", "secure", "switch", "secure", true),
      other("smtp", "username", "text", "username"),
      other("smtp", "password", "secret", "password"),
      other("smtp", "fromEmail", "text", "fromEmail"),
      other("smtp", "fromName", "text", "fromName", true),
    ],
    requiredFields: ["host", "username", "password", "fromEmail"],
  }),
  svc({
    id: "push",
    category: "syncMail",
    level: "instance",
    credential: "none",
    keyless: true,
    enabled: { kind: "push" },
    fields: [admin("relayUrl", "url", "pushRelayUrl", true)],
  }),

  // ---- instance ----------------------------------------------------------------------------
  svc({
    id: "federation",
    category: "instance",
    level: "instance",
    credential: "none",
    keyless: true,
    enabled: { kind: "federation" },
    fields: [admin("origin", "url", "federationOrigin", true)],
  }),
  svc({
    id: "usageStats",
    category: "instance",
    level: "instance",
    credential: "none",
    keyless: true,
    enabled: { kind: "usageStats" },
  }),
  svc({
    id: "updatesTemplates",
    category: "instance",
    level: "instance",
    credential: "url",
    keyless: true,
    enabled: { kind: "adminColumns", columns: ["updateCheckEnabled"] },
    fields: [admin("templateRepoUrl", "url", "templateRepoBaseUrl", true)],
  }),
];

export const SERVICE_BY_ID: ReadonlyMap<string, ServiceDef> = new Map(
  SERVICES.map((s) => [s.id, s])
);

export function getService(id: string): ServiceDef | undefined {
  return SERVICE_BY_ID.get(id);
}

/** The service that owns an `apiKeyResolver` provider id . */
export function serviceForResolverProvider(provider: string): ServiceDef | undefined {
  return SERVICES.find((s) => s.resolverProvider === provider);
}

/** Cloud-AI services (a document leaves the server): every AI service but a local Ollama. */
export const AI_SERVICES: readonly ServiceDef[] = SERVICES.filter((s) => s.ai);

/** Account connections: the things an admin may forbid accounts to connect. */
export const CONNECTION_IDS = ["dawarich", "immich", "photoprism", "strava", "webdav"] as const;
export type ConnectionId = (typeof CONNECTION_IDS)[number];
