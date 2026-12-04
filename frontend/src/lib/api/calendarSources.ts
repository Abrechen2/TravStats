import { api } from "./client";
import type { ServiceDisclosure, UseConfirmation } from "./serviceUse";

/** Calendar sources of the account (spec 2026-11-23-plugins-and-calendar.md, Part A). */
export type CalendarFailureKind =
  "notConfigured" | "unreachable" | "auth" | "notFound" | "protocol" | "invalidUrl";

export interface CalendarCollection {
  href: string;
  name: string;
  /** Set when the last read skipped this calendar (`lastStatus: "partial"`). */
  failedCode?: string;
}

export interface CalendarSource {
  id: string;
  label: string;
  kind: "ics" | "caldav";
  enabled: boolean;
  icsHost: string | null;
  caldavUrl: string | null;
  caldavUsername: string | null;
  credentialSet: boolean;
  collections: CalendarCollection[];
  lastStatus: string | null;
  lastErrorCode: string | null;
  lastCheckedAt: string | null;
}

export interface CalendarSourceList {
  sources: CalendarSource[];
  blocked: "internet_off" | "service_off" | null;
  /** "Kalenderorte zur Zuordnung nachschlagen" — off by default. */
  geocodeLocations: boolean;
  /** Whether lookups really run, and where they would go (absent from older servers). */
  geocode?: CalendarGeocodeState;
}

/**
 * `needsConfirmation`: the switch is on, but the account has not confirmed the geocoder's
 * current host (never, or the admin moved it since) — nothing is looked up until it does.
 */
export type CalendarGeocodeStatus = "off" | "blocked" | "needsConfirmation" | "active";

export interface CalendarGeocodeState {
  status: CalendarGeocodeStatus;
  blocked: "internet_off" | "service_off" | null;
  disclosure: ServiceDisclosure;
}

export interface CalendarTestResult {
  ok: true;
  events: number;
  from: string;
  to: string;
  skippedRules: number;
  /** Calendar objects that did not parse (older servers: absent). */
  skippedEvents?: number;
  /** CalDAV collections that could not be read, each with its failure code. */
  failedCollections?: Array<{ name: string; code: string }>;
}

export type CalendarSourceInput =
  | { kind: "ics"; label: string; icsUrl: string }
  | {
      kind: "caldav";
      label: string;
      url: string;
      username: string;
      password: string;
      collections: CalendarCollection[];
    };

const KINDS: readonly string[] = [
  "notConfigured",
  "unreachable",
  "auth",
  "notFound",
  "protocol",
  "invalidUrl",
];

/** Codes the page names on their own; any other falls back to the kind. */
const CODES: readonly string[] = [
  "PRIVATE_TARGET",
  "CALENDAR_HTTPS_REQUIRED",
  "CALENDAR_TIMEOUT",
  "CALENDAR_TOO_LARGE",
  "CALENDAR_TOO_MANY_EVENTS",
  "CALENDAR_PARSE",
  "CALENDAR_PARSE_TIMEOUT",
  "CALENDAR_UNSAFE_TIMEZONE",
  "CALENDAR_REDIRECT",
  "CALENDAR_XML_TOO_DEEP",
  "CALENDAR_FOREIGN_HREF",
  "CALENDAR_NO_COLLECTIONS",
  "CALENDAR_EGRESS_INTERNET_OFF",
  "CALENDAR_EGRESS_SERVICE_OFF",
  "CALENDAR_SOURCE_LIMIT",
  "CREDENTIALS_REENTRY_REQUIRED",
];

/**
 * The i18n key (namespace `suggestionSources`) for a stored status or a failed
 * request: the specific case first, then the fixed kind, then a neutral line —
 * never the server's prose.
 */
export function calendarFailureKey(kind: unknown, code: unknown): string {
  if (typeof code === "string" && CODES.includes(code)) return `calendar.failure.code.${code}`;
  if (typeof kind === "string" && KINDS.includes(kind)) return `calendar.failure.kind.${kind}`;
  return "calendar.failure.unknown";
}

/**
 * The failure key of a rejected request. A request that got no answer has its own reasons: the
 * test used to give up after the client's 10 s while the server allows the calendar 20 s, so a
 * slow calendar always read "Das hat nicht geklappt" (UAT rc.45).
 */
export function calendarRequestFailureKey(error: unknown): string {
  const failed = error as {
    code?: unknown;
    response?: { status?: number; data?: { error?: unknown; code?: unknown } };
  } | null;
  if (failed && !failed.response) {
    return failed.code === "ECONNABORTED" || failed.code === "ETIMEDOUT"
      ? "calendar.failure.code.CALENDAR_TIMEOUT"
      : failed.code === "ERR_NETWORK"
        ? "calendar.failure.network"
        : "calendar.failure.unknown";
  }
  if (failed?.response?.status === 429) return "calendar.failure.rateLimited";
  const data = failed?.response?.data;
  return calendarFailureKey(data?.error, data?.code);
}

/** Longer than the server's own 20 s per calendar read, so the server's reason arrives. */
const CALENDAR_REQUEST_TIMEOUT_MS = 45_000;

export interface CalendarRule {
  kind: "calendar" | "keyword";
  sourceId: string | null;
  /** calendar rule on a CalDAV source: only that collection (display name); null = whole source. */
  collection?: string | null;
  token: string | null;
  matchMode: "contains" | "startsWith";
  purpose: "private" | "business" | null;
  /** A purpose of the account's catalogue (`builtin:*` | `custom:*`); null: the kind alone. */
  purposeKey?: string | null;
  nameTemplate: string | null;
  placeId: string | null;
}

export const calendarSourcesApi = {
  /** Turning it on answers 409 CONFIRMATION_REQUIRED until the geocoder's host is confirmed. */
  async setGeocodeLocations(
    geocodeLocations: boolean,
    confirmation?: UseConfirmation
  ): Promise<{ geocodeLocations: boolean; geocode?: CalendarGeocodeState }> {
    const { data } = await api.patch("/settings/calendar-sources/preferences", {
      geocodeLocations,
      ...(confirmation ? { confirmation } : {}),
    });
    return data;
  },
  async rules(): Promise<CalendarRule[]> {
    const { data } = await api.get("/settings/calendar-sources/rules");
    return data.rules;
  },
  async saveRules(rules: CalendarRule[]): Promise<CalendarRule[]> {
    const { data } = await api.put("/settings/calendar-sources/rules", { rules });
    return data.rules;
  },
  async list(): Promise<CalendarSourceList> {
    const { data } = await api.get("/settings/calendar-sources");
    return data;
  },
  async add(input: CalendarSourceInput): Promise<CalendarSource> {
    const { data } = await api.post("/settings/calendar-sources", input);
    return data;
  },
  async update(
    id: string,
    patch: Partial<{
      label: string;
      enabled: boolean;
      icsUrl: string;
      url: string;
      username: string;
      password: string;
      collections: CalendarCollection[];
    }>
  ): Promise<CalendarSource> {
    const { data } = await api.patch(`/settings/calendar-sources/${id}`, patch);
    return data;
  },
  async remove(id: string): Promise<void> {
    await api.delete(`/settings/calendar-sources/${id}`);
  },
  async test(id: string): Promise<CalendarTestResult> {
    const { data } = await api.post(
      `/settings/calendar-sources/${id}/test`,
      {},
      { timeout: CALENDAR_REQUEST_TIMEOUT_MS }
    );
    return data;
  },
  async discover(input: {
    url: string;
    username: string;
    password: string;
  }): Promise<CalendarCollection[]> {
    const { data } = await api.post("/settings/calendar-sources/caldav/discover", input, {
      timeout: CALENDAR_REQUEST_TIMEOUT_MS,
    });
    return data.collections;
  },
};
