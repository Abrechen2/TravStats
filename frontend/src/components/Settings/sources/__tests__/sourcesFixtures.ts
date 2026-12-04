import type { CalendarSource } from "../../../../lib/api/calendarSources";
import type { AccountService } from "../../../../lib/api/externalServices";
import type { MailIntakeStatus, MailSourceView } from "../../../../lib/api/mailIntake";
import type { ReadinessItem } from "../../../../lib/api/readiness";
import type { SuggestionPlugin } from "../../../../lib/api/suggestionPlugins";
import type { SourcesFacts } from "../sourcesModel";

/** A fully set-up account: every source connected and every outcome on. */
export function readyFacts(): SourcesFacts {
  return {
    calendar: {
      ok: true,
      value: { sources: [calendarSource()], blocked: null, geocodeLocations: false },
    },
    calendarRules: { ok: true, value: 2 },
    mail: { ok: true, value: mailStatus() },
    plugins: { ok: true, value: { plugins: [plugin()], blocked: null } },
    services: {
      ok: true,
      value: {
        connections: [service("immich")],
        ownKeys: [],
        aiConsents: [],
        instanceProvided: [],
        blocked: [],
      },
    },
    readiness: { ok: true, value: [] },
    trips: { ok: true, value: { workSetup: { calendarBusinessRule: true, plugin: true } } },
    chainsPending: { ok: true, value: 0 },
    switches: {
      trips: true,
      tripPurposes: {
        business: { enabled: true, requireEvidence: true },
        private: { enabled: true },
      },
      stays: true,
      journeySuggestions: true,
    },
    travTrackHeld: true,
    locationSourceHeld: true,
    isAdmin: false,
  };
}

export function calendarSource(over: Partial<CalendarSource> = {}): CalendarSource {
  return {
    id: "c1",
    label: "Work",
    kind: "ics",
    enabled: true,
    icsHost: "cal.example.org",
    caldavUrl: null,
    caldavUsername: null,
    credentialSet: false,
    collections: [],
    lastStatus: "ok",
    lastErrorCode: null,
    lastCheckedAt: null,
    ...over,
  };
}

export function mailSource(over: Partial<MailSourceView> = {}): MailSourceView {
  return {
    host: "imap.example.org",
    port: 993,
    tlsMode: "tls",
    username: "me",
    address: null,
    authservId: "mx.example.org",
    folder: "INBOX",
    enabled: true,
    hasPassword: true,
    lastRunAt: null,
    lastOkAt: null,
    lastError: null,
    lastErrorAt: null,
    prefilter: true,
    keepUnread: true,
    fetchFrom: "now",
    senderDomains: [],
    removedSenderDomains: [],
    subjectKeywords: [],
    removedSubjectKeywords: [],
    skippedCount: 0,
    processedCount: 0,
    ...over,
  };
}

export function mailStatus(over: Partial<MailIntakeStatus> = {}): MailIntakeStatus {
  return {
    off: null,
    source: mailSource(),
    address: null,
    forwardingAvailable: false,
    senders: [],
    prefilterDefaults: {
      senderDomains: [{ domain: "lufthansa.com", brand: "Lufthansa", kind: null }],
      keywords: { de: ["Buchung"], en: ["booking"] },
    },
    ...over,
  };
}

export function plugin(over: Partial<SuggestionPlugin> = {}): SuggestionPlugin {
  return {
    id: "p1",
    name: "Archive",
    url: "https://plugin.example.org",
    precision: "100m",
    enabled: true,
    backfillAllowed: false,
    secretSet: true,
    lastVersion: 1,
    lastOutcome: "ok",
    lastCalledAt: null,
    lastErrorAt: null,
    retryAt: null,
    ...over,
  };
}

export function service(id: string, over: Partial<AccountService> = {}): AccountService {
  return {
    id,
    recommended: null,
    effectiveSource: "account",
    accountDisabled: false,
    configured: true,
    lastTest: null,
    fields: [],
    ...over,
  };
}

export function readinessItem(id: string, titleKey: string): ReadinessItem {
  return {
    id,
    revision: 1,
    scope: "user",
    severity: "recommended",
    status: "needsAction",
    checkedAt: null,
    count: null,
    titleKey,
    consequenceKey: `${titleKey}.c`,
    actionKey: null,
    entryList: false,
    failure: null,
    action: "/settings/telefone",
    blockedBy: null,
    optOutAllowed: true,
    userState: null,
  };
}
