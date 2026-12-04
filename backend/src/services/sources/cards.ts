/**
 * The board's cards from its facts (spec 2026-12-04, option A): one card per
 * source, rule and outcome, its state, a stable reason code with the values its
 * sentence names, the setting that changes it, and when the source last delivered
 * or failed. Pure, so a test walks every state without a database.
 *
 * A group that could not be read is a state of its own (`unknown`); a card never
 * turns a failed read into "nothing set up". The shared demo account's cards for
 * what it cannot connect say so (`demo`) instead.
 */
import {
  DEMO_UNAVAILABLE_CARDS,
  SOURCE_CARD_COLUMN,
  SOURCE_CARD_IDS,
  SOURCE_FIX as FIX,
  type SourceCardId,
  type SourceCardState,
  type SourceColumnId,
  type SourceReasonCode,
} from "../../shared/sourcesBoard";
import type { CheckId } from "../../shared/readinessCatalogue";
import { calendarFailed, pluginFailed } from "../readiness/sourceFacts";
import type { SourcesFacts } from "./facts";

export interface SourceCardView {
  id: SourceCardId;
  column: SourceColumnId;
  state: SourceCardState;
  /** The sentence: a stable code and the values it names. */
  code: SourceReasonCode;
  values: Record<string, string | number>;
  /** `code` when the card is not active (idle, error, unknown, demo), else null. */
  idleReason: SourceReasonCode | null;
  /** The settings address that changes it; null where this account cannot change it. */
  fix: string | null;
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
}

type Body = Omit<SourceCardView, "id" | "column" | "idleReason">;
type Values = Record<string, string | number>;

const SERVICE_NAME: Readonly<Record<string, string>> = {
  immich: "Immich",
  photoprism: "PhotoPrism",
};

const at = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
const latest = (dates: Array<Date | null>): string | null => {
  const ms = dates.filter((d): d is Date => d !== null).map((d) => d.getTime());
  return ms.length > 0 ? new Date(Math.max(...ms)).toISOString() : null;
};

const body = (
  state: SourceCardState,
  code: SourceReasonCode,
  fix: string | null,
  values: Values = {},
  times: { ok?: string | null; err?: string | null } = {}
): Body => ({
  state,
  code,
  values,
  fix,
  lastSuccessAt: times.ok ?? null,
  lastErrorAt: times.err ?? null,
});

const unreadable = (fix: string | null): Body => body("unknown", "reason.unreadable", fix);

const blockedCode = (blocked: "internet_off" | "service_off"): SourceReasonCode =>
  blocked === "internet_off" ? "reason.internetOff" : "reason.serviceOff";

/**
 * A readiness check of this account that needs action — or, when one of them could
 * not run at all, the card is unknown: a failed check is no evidence of "ready".
 */
function openCheck(facts: SourcesFacts, ids: readonly CheckId[]): Body | null {
  if (!facts.readiness.ok) return null;
  for (const id of ids) {
    if (facts.readiness.value.get(id)?.failed) return unreadable(null);
  }
  for (const id of ids) {
    const e = facts.readiness.value.get(id);
    if (e?.status === "needsAction") {
      return body("idle", "reason.check", null, {
        checkId: id,
        ...(e.count !== null ? { count: e.count } : {}),
      });
    }
  }
  return null;
}

function calendar(facts: SourcesFacts): Body {
  if (!facts.calendar.ok) return unreadable(FIX.calendar);
  const { sources, blocked } = facts.calendar.value;
  if (blocked) return body("idle", blockedCode(blocked), FIX.calendar);
  if (sources.length === 0) return body("idle", "reason.calendar.none", FIX.calendar);
  const active = sources.filter((s) => s.enabled);
  if (active.length === 0) return body("idle", "reason.paused", FIX.calendar);
  const times = {
    ok: latest(active.filter((s) => !calendarFailed(s.lastStatus)).map((s) => s.lastCheckedAt)),
    err: latest(active.filter((s) => calendarFailed(s.lastStatus)).map((s) => s.lastCheckedAt)),
  };
  const failed = active.find((s) => calendarFailed(s.lastStatus));
  if (failed) {
    const values: Values = { kind: failed.lastStatus ?? "unknown" };
    if (failed.lastErrorCode) values.code = failed.lastErrorCode;
    return body("error", "error.calendar", FIX.calendar, values, times);
  }
  // The geocoder switch is on, but its host is not confirmed: matching runs without lookups.
  if (facts.calendar.value.geocodeStatus === "needsConfirmation")
    return body(
      "info",
      "ready.calendarGeocodeUnconfirmed",
      FIX.calendar,
      { count: active.length },
      times
    );
  return body("ready", "ready.calendar", FIX.calendar, { count: active.length }, times);
}

function mail(facts: SourcesFacts): Body {
  if (!facts.mail.ok) return unreadable(FIX.mail);
  const { off, source, address } = facts.mail.value;
  if (off === "admin") return body("idle", "reason.mail.admin", null);
  if (off === "forbidden") return body("idle", "reason.mail.forbidden", null);
  const times = { ok: at(source?.lastOkAt), err: at(source?.lastErrorAt) };
  if (source?.lastError)
    return body("error", "error.mail", FIX.mail, { kind: source.lastError }, times);
  if (source?.enabled && off !== "account")
    return body("ready", "ready.mailbox", FIX.mail, { host: source.host }, times);
  if (address) return body("ready", "ready.mailForwarding", FIX.mail);
  if (source) return body("idle", "reason.paused", FIX.mail, {}, times);
  if (off === "account") return body("idle", "reason.mail.off", FIX.mail);
  return body("idle", "reason.mail.none", FIX.mail);
}

function plugins(facts: SourcesFacts): Body {
  if (!facts.plugins.ok) return unreadable(FIX.plugins);
  const { plugins: list, blocked } = facts.plugins.value;
  if (blocked) return body("idle", blockedCode(blocked), FIX.plugins);
  if (list.length === 0) return body("idle", "reason.plugins.none", FIX.plugins);
  const active = list.filter((p) => p.enabled);
  if (active.length === 0) return body("idle", "reason.paused", FIX.plugins);
  const times = {
    ok: latest(active.filter((p) => !pluginFailed(p.lastOutcome)).map((p) => p.lastCalledAt)),
    err: latest(active.map((p) => p.lastErrorAt)),
  };
  const failed = active.find((p) => pluginFailed(p.lastOutcome));
  if (failed)
    return body(
      "error",
      "error.plugins",
      FIX.plugins,
      { outcome: failed.lastOutcome ?? "" },
      times
    );
  return body("ready", "ready.plugins", FIX.plugins, { count: active.length }, times);
}

function travtrack(facts: SourcesFacts): Body {
  if (!facts.location.ok) return unreadable(FIX.travtrack);
  if (!facts.location.value.travTrackHeld)
    return body("idle", "reason.travtrack.notOffered", facts.isAdmin ? FIX.travtrackOffer : null);
  // The readiness checks are this card's evidence: unread, its state is unknown.
  if (!facts.readiness.ok) return unreadable(FIX.travtrack);
  const open = openCheck(facts, ["user.travtrackSilent", "user.firstPosition"]);
  if (open) return { ...open, fix: FIX.travtrack };
  return body("ready", "ready.travtrack", FIX.travtrack);
}

function photos(facts: SourcesFacts): Body {
  if (!facts.photos.ok) return unreadable(FIX.photos);
  const { connected, allBlocked, notLent } = facts.photos.value;
  const name = (id: string): string => SERVICE_NAME[id] ?? id;
  const tests = connected.flatMap((c) => (c.lastTest ? [c.lastTest] : []));
  const times = {
    ok: latest(tests.filter((t) => t.ok).map((t) => new Date(t.at))),
    err: latest(tests.filter((t) => !t.ok).map((t) => new Date(t.at))),
  };
  const failing = connected.find((c) => c.lastTest && !c.lastTest.ok);
  if (failing)
    return body("error", "error.photos", FIX.photos, { service: name(failing.id) }, times);
  if (connected.length > 0) {
    const services = connected.map((c) => name(c.id)).join(", ");
    return body("ready", "ready.photos", FIX.photos, { services }, times);
  }
  if (allBlocked) return body("idle", "reason.serviceOff", facts.isAdmin ? FIX.services : null);
  if (notLent) return body("idle", "reason.photos.notAvailable", null);
  return body("idle", "reason.photos.none", FIX.photos);
}

/** Brand rules (spec item c): how many there are, and how many branches wait for a yes. */
function chains(facts: SourcesFacts): Body {
  if (!facts.chains.ok) return unreadable(FIX.chains);
  const { rules, pending } = facts.chains.value;
  if (rules === 0) return body("info", "info.chains", FIX.chains);
  return body("ready", "ready.chains", FIX.chains, { count: rules, pending });
}

function calendarRules(facts: SourcesFacts): Body {
  if (!facts.calendarRules.ok || !facts.calendar.ok) return unreadable(FIX.calendar);
  if (facts.calendar.value.sources.length === 0)
    return body("idle", "reason.needsCalendar", FIX.calendar);
  const count = facts.calendarRules.value;
  if (count === 0) return body("idle", "reason.rules.none", FIX.calendar);
  const business = facts.workSetup.ok && facts.workSetup.value.calendarBusinessRule;
  return body("ready", business ? "ready.rulesBusiness" : "ready.rules", FIX.calendar, { count });
}

function pluginEvidence(facts: SourcesFacts): Body {
  if (!facts.plugins.ok) return unreadable(FIX.plugins);
  const active = facts.plugins.value.plugins.filter((p) => p.enabled);
  if (facts.plugins.value.blocked || active.length === 0)
    return body("idle", "reason.needsPlugin", FIX.plugins);
  return body("ready", "ready.pluginEvidence", FIX.plugins);
}

function mailClasses(facts: SourcesFacts): Body {
  if (!facts.mail.ok) return unreadable(FIX.mail);
  const { source, address, senderDomains, languages } = facts.mail.value;
  if (!source && !address) return body("idle", "reason.needsMail", FIX.mail);
  return body("ready", "ready.mailClasses", FIX.mail, {
    count: senderDomains,
    languages: languages.join(", "),
  });
}

function tripSuggestions(facts: SourcesFacts): Body {
  const fix = FIX.tripSuggestions;
  if (!facts.switches.ok) return unreadable(fix);
  const { trips, tripPurposes } = facts.switches.value;
  if (!trips) return body("idle", "reason.switchedOff", fix);
  if (!tripPurposes.business.enabled && !tripPurposes.private.enabled)
    return body("idle", "reason.trips.noPurpose", fix);
  if (!facts.workSetup.ok) return unreadable(fix);
  const setup = facts.workSetup.value;
  if (tripPurposes.business.enabled && setup.calendarUnavailable === "readFailed")
    return body("error", "error.tripsCalendar", FIX.calendar);
  const needsEvidence = tripPurposes.business.enabled && tripPurposes.business.requireEvidence;
  // Business without its evidence proposes nothing, but a private suggestion still can.
  if (
    needsEvidence &&
    !tripPurposes.private.enabled &&
    !setup.calendarBusinessRule &&
    !setup.plugin
  )
    return body("idle", "reason.trips.noEvidence", FIX.calendar);
  return body("ready", "ready.tripSuggestions", fix);
}

function placeVisits(facts: SourcesFacts): Body {
  if (!facts.switches.ok || !facts.location.ok) return unreadable(FIX.placeVisits);
  if (!facts.switches.value.stays) return body("idle", "reason.switchedOff", FIX.placeVisits);
  if (!facts.location.value.locationSourceHeld)
    return body("idle", "reason.needsLocation", FIX.travtrack);
  if (!facts.readiness.ok) return unreadable(FIX.placeVisits);
  const open = openCheck(facts, ["user.visitScanBacklog"]);
  if (open) return { ...open, fix: FIX.placeVisits };
  return body("ready", "ready.placeVisits", FIX.placeVisits);
}

function documents(facts: SourcesFacts): Body {
  if (!facts.mail.ok) return unreadable(FIX.mail);
  const { source, off } = facts.mail.value;
  if (off === "admin") return body("idle", "reason.mail.admin", null);
  if (off === "forbidden") return body("idle", "reason.mail.forbidden", null);
  if (!source) return body("idle", "reason.needsMailbox", FIX.mail);
  // Nothing is attached while the mailbox is not being read.
  if (source.lastError)
    return body(
      "error",
      "error.mail",
      FIX.mail,
      { kind: source.lastError },
      {
        err: at(source.lastErrorAt),
      }
    );
  if (!source.enabled || off === "account") return body("idle", "reason.paused", FIX.mail);
  if (!source.authservId?.trim()) return body("idle", "reason.documents.noAuthserv", FIX.mail);
  return body("ready", "ready.documents", FIX.mail);
}

function journeys(facts: SourcesFacts): Body {
  if (!facts.switches.ok || !facts.location.ok) return unreadable(FIX.journeys);
  if (!facts.switches.value.journeySuggestions)
    return body("idle", "reason.switchedOff", FIX.journeys);
  if (!facts.location.value.travTrackHeld)
    return body("idle", "reason.needsTravtrack", FIX.travtrack);
  return body("ready", "ready.journeys", FIX.journeys);
}

const BUILD: Readonly<Record<SourceCardId, (facts: SourcesFacts) => Body>> = {
  calendar,
  mail,
  plugins,
  travtrack,
  photos,
  chains,
  calendarRules,
  purposes: () => body("info", "info.purposes", FIX.purposes),
  pluginEvidence,
  mailClasses,
  tripSuggestions,
  placeVisits,
  documents,
  journeys,
};

const ACTIVE: ReadonlySet<SourceCardState> = new Set(["ready", "info"]);
const DEMO: ReadonlySet<SourceCardId> = new Set(DEMO_UNAVAILABLE_CARDS);

/** Every card of the board, column by column, in reading order. */
export function buildSourceCards(facts: SourcesFacts): SourceCardView[] {
  return SOURCE_CARD_IDS.map((id) => {
    const b = facts.demo && DEMO.has(id) ? body("demo", "reason.demo", null) : BUILD[id](facts);
    return {
      id,
      column: SOURCE_CARD_COLUMN[id],
      ...b,
      idleReason: ACTIVE.has(b.state) ? null : b.code,
    };
  });
}
