import type { CalendarSourceList } from "../../../lib/api/calendarSources";
import { calendarFailureKey } from "../../../lib/api/calendarSources";
import type { AccountExternalServices } from "../../../lib/api/externalServices";
import { MAIL_SOURCE_ERRORS, type MailIntakeStatus } from "../../../lib/api/mailIntake";
import type { ReadinessItem } from "../../../lib/api/readiness";
import { pluginFailureKey, type SuggestionPlugin } from "../../../lib/api/suggestionPlugins";
import type { TripPurposes } from "../../../lib/api/types";
import type { TripSuggestionList } from "../../../types/tripSuggestion";

/**
 * "Quellen & Automatik" (spec 2026-12-04-sources-and-automation.md, option A):
 * one card per source, rule and outcome, each with its state in one sentence and,
 * when it is quiet, why. Pure: the facts come from endpoints that already exist
 * (each source's own status, the readiness checks, the catalogue's `blocked`
 * list, the account switches), so a test can walk every state without a server.
 *
 * A read that failed is a state of its own ("unknown", drawn as an error): a
 * card never turns a failed read into "nothing set up".
 */

/** The section index of the wiki; the per-source pages come later (spec §6). */
export const WIKI_SECTION_URL = "https://travstats.de/docs/sources-and-automation/";

export type ColumnId = "sources" | "rules" | "outcomes";
export const COLUMNS: readonly ColumnId[] = ["sources", "rules", "outcomes"];

export type CardId =
  | "calendar"
  | "mail"
  | "plugins"
  | "travtrack"
  | "photos"
  | "chains"
  | "calendarRules"
  | "purposes"
  | "pluginEvidence"
  | "mailClasses"
  | "tripSuggestions"
  | "placeVisits"
  | "documents"
  | "journeys";

export type CardState = "ready" | "idle" | "error" | "unknown" | "info";

/** An i18n key with its namespace (`sources:…`, `readiness:…`) and its values. */
export interface Line {
  key: string;
  values?: Record<string, string | number>;
}

export interface SourceCard {
  id: CardId;
  column: ColumnId;
  state: CardState;
  line: Line;
  /** The settings address that changes it; null where an account cannot change it. */
  fix: string | null;
  /** Sources carry a privacy line: what is stored here, what leaves the server. */
  privacy: boolean;
}

export type Read<T> = { ok: true; value: T } | { ok: false };

export interface SourcesFacts {
  calendar: Read<CalendarSourceList>;
  calendarRules: Read<number>;
  mail: Read<MailIntakeStatus>;
  plugins: Read<{ plugins: SuggestionPlugin[]; blocked: "internet_off" | "service_off" | null }>;
  services: Read<AccountExternalServices>;
  readiness: Read<ReadinessItem[]>;
  trips: Read<Pick<TripSuggestionList, "workSetup" | "disabled">>;
  chainsPending: Read<number>;
  switches: {
    trips: boolean;
    tripPurposes: TripPurposes;
    stays: boolean;
    journeySuggestions: boolean;
  };
  travTrackHeld: boolean;
  locationSourceHeld: boolean;
  isAdmin: boolean;
}

/** Where each card's setting lives. */
export const FIX = {
  calendar: "/settings/quellen#ttCalendar",
  plugins: "/settings/quellen#ttPlugins",
  mail: "/settings/daten#daten-einlesen",
  travtrack: "/settings/tt-aufz",
  travtrackOffer: "/settings/tt-bereit",
  photos: "/settings/dienstek?service=immich",
  services: "/settings/dienste",
  chains: "/places",
  purposes: "/settings/reisen#suggestions",
  tripSuggestions: "/settings/reisen#suggestions",
  placeVisits: "/settings/tt-erk#ttDetect",
  journeys: "/settings/reisen?match=jfrag",
} as const;

const PHOTO_SERVICES = ["immich", "photoprism"] as const;
const SERVICE_NAME: Readonly<Record<string, string>> = {
  immich: "Immich",
  photoprism: "PhotoPrism",
};
const PLUGIN_FAILURE_PREFIX = "plugins.failure.reason.";

const line = (key: string, values?: Line["values"]): Line =>
  values ? { key: `sources:${key}`, values } : { key: `sources:${key}` };

const card = (
  id: CardId,
  column: ColumnId,
  state: CardState,
  l: Line,
  fix: string | null
): SourceCard => ({ id, column, state, line: l, fix, privacy: column === "sources" });

const unreadable = (id: CardId, column: ColumnId, fix: string | null): SourceCard =>
  card(id, column, "unknown", line("reason.unreadable"), fix);

/** A readiness check of this account that needs action, as the card's reason. */
function openCheck(facts: SourcesFacts, ids: readonly string[]): ReadinessItem | undefined {
  if (!facts.readiness.ok) return undefined;
  return facts.readiness.value.find((i) => ids.includes(i.id) && i.status === "needsAction");
}

function checkLine(item: ReadinessItem): Line {
  return item.count === null
    ? { key: `readiness:${item.titleKey}` }
    : { key: `readiness:${item.titleKey}`, values: { count: item.count } };
}

const blockedLine = (blocked: "internet_off" | "service_off"): Line =>
  line(blocked === "internet_off" ? "reason.internetOff" : "reason.serviceOff");

function calendarCard(facts: SourcesFacts): SourceCard {
  if (!facts.calendar.ok) return unreadable("calendar", "sources", FIX.calendar);
  const { sources, blocked } = facts.calendar.value;
  if (blocked) return card("calendar", "sources", "idle", blockedLine(blocked), FIX.calendar);
  if (sources.length === 0)
    return card("calendar", "sources", "idle", line("reason.calendar.none"), FIX.calendar);
  const active = sources.filter((s) => s.enabled);
  if (active.length === 0)
    return card("calendar", "sources", "idle", line("reason.paused"), FIX.calendar);
  const failed = active.find((s) => s.lastStatus && !["ok", "partial"].includes(s.lastStatus));
  if (failed) {
    const key = calendarFailureKey(failed.lastStatus, failed.lastErrorCode);
    return card("calendar", "sources", "error", { key: `suggestionSources:${key}` }, FIX.calendar);
  }
  // The geocoder switch is on, but its host is not confirmed: matching runs without lookups.
  if (facts.calendar.value.geocode?.status === "needsConfirmation")
    return card(
      "calendar",
      "sources",
      "info",
      line("ready.calendarGeocodeUnconfirmed", { count: active.length }),
      FIX.calendar
    );
  return card(
    "calendar",
    "sources",
    "ready",
    line("ready.calendar", { count: active.length }),
    FIX.calendar
  );
}

/** The mail source's stored error in the mail card's own words. */
function mailErrorLine(error: string): Line {
  const known = (MAIL_SOURCE_ERRORS as readonly string[]).includes(error);
  return { key: known ? `mailIntake:errors.${error}` : "mailIntake:errors.protocol_error" };
}

function mailCard(facts: SourcesFacts): SourceCard {
  if (!facts.mail.ok) return unreadable("mail", "sources", FIX.mail);
  const { off, source, address } = facts.mail.value;
  if (off === "admin" || off === "forbidden")
    return card("mail", "sources", "idle", line(`reason.mail.${off}`), null);
  if (source?.lastError) {
    const known = (MAIL_SOURCE_ERRORS as readonly string[]).includes(source.lastError);
    const key = known
      ? `mailIntake:errors.${source.lastError}`
      : "mailIntake:errors.protocol_error";
    return card("mail", "sources", "error", { key }, FIX.mail);
  }
  if (source?.enabled)
    return card("mail", "sources", "ready", line("ready.mailbox", { host: source.host }), FIX.mail);
  if (address) return card("mail", "sources", "ready", line("ready.mailForwarding"), FIX.mail);
  if (source) return card("mail", "sources", "idle", line("reason.paused"), FIX.mail);
  if (off === "account") return card("mail", "sources", "idle", line("reason.mail.off"), FIX.mail);
  return card("mail", "sources", "idle", line("reason.mail.none"), FIX.mail);
}

function pluginsCard(facts: SourcesFacts): SourceCard {
  if (!facts.plugins.ok) return unreadable("plugins", "sources", FIX.plugins);
  const { plugins, blocked } = facts.plugins.value;
  if (blocked) return card("plugins", "sources", "idle", blockedLine(blocked), FIX.plugins);
  if (plugins.length === 0)
    return card("plugins", "sources", "idle", line("reason.plugins.none"), FIX.plugins);
  const active = plugins.filter((p) => p.enabled);
  if (active.length === 0)
    return card("plugins", "sources", "idle", line("reason.paused"), FIX.plugins);
  const failed = active.find((p) =>
    pluginFailureKey(p.lastOutcome).startsWith(PLUGIN_FAILURE_PREFIX)
  );
  if (failed)
    return card(
      "plugins",
      "sources",
      "error",
      { key: `suggestionSources:${pluginFailureKey(failed.lastOutcome)}` },
      FIX.plugins
    );
  return card(
    "plugins",
    "sources",
    "ready",
    line("ready.plugins", { count: active.length }),
    FIX.plugins
  );
}

function travTrackCard(facts: SourcesFacts): SourceCard {
  if (!facts.travTrackHeld)
    return card(
      "travtrack",
      "sources",
      "idle",
      line("reason.travtrack.notOffered"),
      facts.isAdmin ? FIX.travtrackOffer : null
    );
  // The readiness checks are this card's evidence: unread, its state is unknown.
  if (!facts.readiness.ok) return unreadable("travtrack", "sources", FIX.travtrack);
  const open = openCheck(facts, ["user.travtrackSilent", "user.firstPosition"]);
  if (open) return card("travtrack", "sources", "idle", checkLine(open), open.action);
  return card("travtrack", "sources", "ready", line("ready.travtrack"), FIX.travtrack);
}

function photosCard(facts: SourcesFacts): SourceCard {
  if (!facts.services.ok) return unreadable("photos", "sources", FIX.photos);
  const { connections, blocked } = facts.services.value;
  const libraries = connections.filter((c) => (PHOTO_SERVICES as readonly string[]).includes(c.id));
  const connected = libraries.filter(
    (c) => c.configured && !c.accountDisabled && c.effectiveSource !== "off"
  );
  const failing = connected.find((c) => c.lastTest && !c.lastTest.ok);
  if (failing)
    return card(
      "photos",
      "sources",
      "error",
      line("error.photos", { service: SERVICE_NAME[failing.id] ?? failing.id }),
      FIX.photos
    );
  if (connected.length > 0)
    return card(
      "photos",
      "sources",
      "ready",
      line("ready.photos", {
        services: connected.map((c) => SERVICE_NAME[c.id] ?? c.id).join(", "),
      }),
      FIX.photos
    );
  const off = blocked.filter((b) => (PHOTO_SERVICES as readonly string[]).includes(b.id));
  if (off.length === PHOTO_SERVICES.length)
    return card(
      "photos",
      "sources",
      "idle",
      line("reason.serviceOff"),
      facts.isAdmin ? FIX.services : null
    );
  return card("photos", "sources", "idle", line("reason.photos.none"), FIX.photos);
}

function chainsCard(facts: SourcesFacts): SourceCard {
  if (!facts.chainsPending.ok) return unreadable("chains", "sources", FIX.chains);
  const pending = facts.chainsPending.value;
  if (pending > 0)
    return card("chains", "sources", "ready", line("ready.chains", { count: pending }), FIX.chains);
  return card("chains", "sources", "info", line("info.chains"), FIX.chains);
}

function calendarRulesCard(facts: SourcesFacts): SourceCard {
  const id = "calendarRules";
  if (!facts.calendarRules.ok) return unreadable(id, "rules", FIX.calendar);
  const hasSource = facts.calendar.ok && facts.calendar.value.sources.length > 0;
  if (!hasSource) return card(id, "rules", "idle", line("reason.needsCalendar"), FIX.calendar);
  const count = facts.calendarRules.value;
  if (count === 0) return card(id, "rules", "idle", line("reason.rules.none"), FIX.calendar);
  const business = facts.trips.ok && facts.trips.value.workSetup?.calendarBusinessRule === true;
  return card(
    id,
    "rules",
    "ready",
    line(business ? "ready.rulesBusiness" : "ready.rules", { count }),
    FIX.calendar
  );
}

function purposesCard(): SourceCard {
  return card("purposes", "rules", "info", line("info.purposes"), FIX.purposes);
}

function pluginEvidenceCard(facts: SourcesFacts): SourceCard {
  const id = "pluginEvidence";
  if (!facts.plugins.ok) return unreadable(id, "rules", FIX.plugins);
  const active = facts.plugins.value.plugins.filter((p) => p.enabled);
  if (facts.plugins.value.blocked || active.length === 0)
    return card(id, "rules", "idle", line("reason.needsPlugin"), FIX.plugins);
  return card(id, "rules", "ready", line("ready.pluginEvidence"), FIX.plugins);
}

function mailClassesCard(facts: SourcesFacts): SourceCard {
  const id = "mailClasses";
  if (!facts.mail.ok) return unreadable(id, "rules", FIX.mail);
  const { source, address, prefilterDefaults } = facts.mail.value;
  if (!source && !address) return card(id, "rules", "idle", line("reason.needsMail"), FIX.mail);
  const languages = Object.entries(prefilterDefaults.keywords)
    .filter(([, words]) => words.length > 0)
    .map(([lang]) => lang.toUpperCase())
    .join(", ");
  return card(
    id,
    "rules",
    "ready",
    line("ready.mailClasses", { count: prefilterDefaults.senderDomains.length, languages }),
    FIX.mail
  );
}

function tripSuggestionsCard(facts: SourcesFacts): SourceCard {
  const id = "tripSuggestions";
  const { trips, tripPurposes } = facts.switches;
  if (!trips) return card(id, "outcomes", "idle", line("reason.switchedOff"), FIX.tripSuggestions);
  if (!tripPurposes.business.enabled && !tripPurposes.private.enabled)
    return card(id, "outcomes", "idle", line("reason.trips.noPurpose"), FIX.tripSuggestions);
  if (!facts.trips.ok) return unreadable(id, "outcomes", FIX.tripSuggestions);
  const setup = facts.trips.value.workSetup;
  if (setup?.calendarUnavailable === "readFailed")
    return card(id, "outcomes", "error", line("error.tripsCalendar"), FIX.calendar);
  const needsEvidence = tripPurposes.business.enabled && tripPurposes.business.requireEvidence;
  if (needsEvidence && setup && !setup.calendarBusinessRule && !setup.plugin)
    return card(id, "outcomes", "idle", line("reason.trips.noEvidence"), FIX.calendar);
  return card(id, "outcomes", "ready", line("ready.tripSuggestions"), FIX.tripSuggestions);
}

function placeVisitsCard(facts: SourcesFacts): SourceCard {
  const id = "placeVisits";
  if (!facts.switches.stays)
    return card(id, "outcomes", "idle", line("reason.switchedOff"), FIX.placeVisits);
  if (!facts.locationSourceHeld)
    return card(id, "outcomes", "idle", line("reason.needsLocation"), FIX.travtrack);
  if (!facts.readiness.ok) return unreadable(id, "outcomes", FIX.placeVisits);
  const open = openCheck(facts, ["user.visitScanBacklog"]);
  if (open) return card(id, "outcomes", "idle", checkLine(open), open.action);
  return card(id, "outcomes", "ready", line("ready.placeVisits"), FIX.placeVisits);
}

function documentsCard(facts: SourcesFacts): SourceCard {
  const id = "documents";
  if (!facts.mail.ok) return unreadable(id, "outcomes", FIX.mail);
  const { source, off } = facts.mail.value;
  if (off === "admin" || off === "forbidden")
    return card(id, "outcomes", "idle", line(`reason.mail.${off}`), null);
  if (!source) return card(id, "outcomes", "idle", line("reason.needsMailbox"), FIX.mail);
  // Nothing is attached while the mailbox is not being read.
  if (source.lastError)
    return card(id, "outcomes", "error", mailErrorLine(source.lastError), FIX.mail);
  if (!source.enabled || off === "account")
    return card(id, "outcomes", "idle", line("reason.paused"), FIX.mail);
  if (!source.authservId)
    return card(id, "outcomes", "idle", line("reason.documents.noAuthserv"), FIX.mail);
  return card(id, "outcomes", "ready", line("ready.documents"), FIX.mail);
}

function journeysCard(facts: SourcesFacts): SourceCard {
  const id = "journeys";
  if (!facts.switches.journeySuggestions)
    return card(id, "outcomes", "idle", line("reason.switchedOff"), FIX.journeys);
  if (!facts.travTrackHeld)
    return card(id, "outcomes", "idle", line("reason.needsTravtrack"), FIX.travtrack);
  return card(id, "outcomes", "ready", line("ready.journeys"), FIX.journeys);
}

/** Every card of the board, column by column, in reading order. */
export function buildSourceCards(facts: SourcesFacts): SourceCard[] {
  return [
    calendarCard(facts),
    mailCard(facts),
    pluginsCard(facts),
    travTrackCard(facts),
    photosCard(facts),
    chainsCard(facts),
    calendarRulesCard(facts),
    purposesCard(),
    pluginEvidenceCard(facts),
    mailClassesCard(facts),
    tripSuggestionsCard(facts),
    placeVisitsCard(facts),
    documentsCard(facts),
    journeysCard(facts),
  ];
}
