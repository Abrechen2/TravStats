import type { TripSuggestionPurposes } from "../settings/suggestionSwitches";
import type { TripNameLanguage } from "../trip/tripGrouping";
import { addDays } from "./time";
import type { PresenceEntry, TripSuggestion } from "./types";

/**
 * Trip suggestions by purpose (spec 2026-12-01-trip-suggestions-by-purpose), pure.
 *
 * Every candidate of the stream — an engine proposal or a TravTrack trip question —
 * gets a class: **business** when a calendar event or a plugin visit backs it
 * (`PurposeEvidence` on a day of the run, one day of slack at either edge) or when
 * all its anchor members are business entries; everything else, unknown purpose
 * included, is **private**. The account's per-purpose switches then show or hide it,
 * and a hidden card is counted (`HiddenCounts`) so it never just goes missing.
 *
 * A business trip needs a BACKED night away — a stay or night-train night of its own
 * entries, or a night TravTrack saw away (last fix of D and first of D+1). The engine's
 * implied night (two far days, `IMPLIED_NIGHT_KM`) does not count here: a customer
 * 90 km away visited on consecutive days from home is the owner's day-visit case, and
 * it stays a place visit, never a trip.
 *
 * Imported business entries are data, not evidence (owner, 2026-12-01): they can make
 * a candidate business through its members, never satisfy `requireEvidence`.
 */

/** One business-backed visit: a calendar event under a business rule, or a plugin answer. */
export interface PurposeEvidence {
  /** Local day of the visit (an event over several days yields one entry per day). */
  day: string;
  /** Calendar only: the event this day belongs to, so a multi-day event counts once. */
  eventId?: string;
  /** For the chronological order of names. */
  startMs: number;
  source: "calendar" | "plugin";
  /** The visit's town, for the trip name; null when nothing says. */
  town: string | null;
  /** The calendar keyword rule's token ("WAR"); null when none. */
  visitType: string | null;
  /** The customer (the finding's name) — on the card only, never in the trip name. */
  customer: string | null;
}

export type HiddenReason = "business" | "private" | "noEvidence";
export type HiddenCounts = Record<HiddenReason, number>;

/** What the gate adds to a shown business card (contract 2026-12-01, additive). */
export interface PurposeMeta {
  name: string;
  evidence: { calendar: number; plugin: number };
  visitTypes?: string[];
  customers?: string[];
  mixed?: true;
  purpose?: "business";
}

export type GateVerdict =
  { show: true; meta: PurposeMeta | null } | { show: false; hidden: HiddenReason | null };

/**
 * Place categories of an incidental stop: private by nature, and never a reason a
 * trip is not all-business (a lunch on a customer trip is still a business trip).
 */
export const INCIDENTAL_CATEGORIES: ReadonlySet<string> = new Set([
  "restaurant",
  "shopping",
  "service_area",
  "cafe",
  "shop",
  "fuel",
  "parking",
]);

export const NAME_MAX = 80;
const MAX_PLACES = 3;
const MAX_TYPES = 2;
const EDGE_SLACK_DAYS = 1;

export interface GateContext {
  purposes: TripSuggestionPurposes;
  evidence: readonly PurposeEvidence[];
  /** Nights (the day each began) TravTrack saw away from home. */
  travTrackNights: ReadonlySet<string>;
  language: TripNameLanguage;
  /**
   * The calendar could not be read (yet): business evidence is UNKNOWN, not none. A candidate
   * nothing else backs is then shown undecorated instead of hidden as private / no-evidence.
   */
  calendarUnknown?: boolean;
}

export interface Candidate {
  startDay: string;
  endDay: string;
  /** The candidate's own entries (engine members); empty for a TravTrack question. */
  members: readonly PresenceEntry[];
  /** Whether accepting makes a new trip — only then must a business trip hold a night. */
  newTrip: boolean;
}

export const isAnchor = (e: PresenceEntry): boolean =>
  !(e.domain === "place" && e.placeCategory && INCIDENTAL_CATEGORIES.has(e.placeCategory));

export function evidenceIn(
  span: { startDay: string; endDay: string },
  evidence: readonly PurposeEvidence[]
): PurposeEvidence[] {
  const from = addDays(span.startDay, -EDGE_SLACK_DAYS);
  const to = addDays(span.endDay, EDGE_SLACK_DAYS);
  return evidence.filter((e) => e.day >= from && e.day <= to).sort((a, b) => a.startMs - b.startMs);
}

/** Nights of `[startDay, endDay)` an own entry or TravTrack backs. */
export function backedNights(c: Candidate, travTrackNights: ReadonlySet<string>): number {
  const nights = new Set([...c.members.flatMap((m) => m.nights), ...travTrackNights]);
  let n = 0;
  for (let day = c.startDay; day < c.endDay; day = addDays(day, 1)) if (nights.has(day)) n++;
  return n;
}

function distinct(values: readonly (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const v of values) {
    const t = v?.trim();
    if (!t || seen.has(t.toLocaleLowerCase())) continue;
    seen.add(t.toLocaleLowerCase());
    out.push(t);
  }
  return out;
}

/** Visit types, most frequent first (ties: first seen), at most two. */
export function visitTypesOf(evidence: readonly PurposeEvidence[]): string[] {
  const counts = new Map<string, { n: number; first: number; label: string }>();
  evidence.forEach((e, i) => {
    const t = e.visitType?.trim();
    if (!t) return;
    const key = t.toLocaleLowerCase();
    const c = counts.get(key);
    counts.set(key, c ? { ...c, n: c.n + 1 } : { n: 1, first: i, label: t });
  });
  return [...counts.values()]
    .sort((a, b) => b.n - a.n || a.first - b.first)
    .slice(0, MAX_TYPES)
    .map((c) => c.label);
}

/**
 * `Dienstreise Bad Hindelang – Sonthofen – Landeck: Wartung` (EN `Business trip …`):
 * the towns of the evidenced and anchor visits in time order, at most three then "+N",
 * and the visit types. The customer is never part of it (owner, 2026-12-01: names
 * reach exports and shares; the customer stays on the card).
 */
export function businessTripName(
  towns: readonly string[],
  types: readonly string[],
  language: TripNameLanguage
): string {
  const head = language === "en" ? "Business trip" : "Dienstreise";
  const shown = towns.slice(0, MAX_PLACES).join(" – ");
  const more = towns.length > MAX_PLACES ? ` +${towns.length - MAX_PLACES}` : "";
  const places = shown ? ` ${shown}${more}` : "";
  const kind = types.length ? `: ${types.join("/")}` : "";
  const name = `${head}${places}${kind}`;
  return name.length > NAME_MAX ? `${name.slice(0, NAME_MAX - 1).trimEnd()}…` : name;
}

function businessMeta(
  c: Candidate,
  backing: readonly PurposeEvidence[],
  anchors: readonly PresenceEntry[],
  language: TripNameLanguage
): PurposeMeta {
  const timeline = [
    ...backing.map((e) => ({ day: e.day, order: e.startMs, town: e.town })),
    // An entry has no time here: on a shared day it follows the day's visits (a hotel is
    // checked into in the evening, after the customer).
    ...anchors.map((a) => ({ day: a.startDay, order: Number.MAX_SAFE_INTEGER, town: a.city })),
  ].sort((a, b) => a.day.localeCompare(b.day) || a.order - b.order);
  const towns = distinct(timeline.map((t) => t.town));
  const types = visitTypesOf(backing);
  const customers = distinct(backing.map((e) => e.customer)).slice(0, MAX_PLACES);
  const allBusiness = anchors.every((a) => a.purpose === "business");
  const evidenced = backing.length > 0;
  return {
    name: businessTripName(towns, types, language),
    evidence: {
      calendar: new Set(
        backing
          .filter((e) => e.source === "calendar")
          .map((e) => e.eventId ?? `${e.day}|${e.startMs}`)
      ).size,
      plugin: backing.filter((e) => e.source === "plugin").length,
    },
    ...(types.length ? { visitTypes: types } : {}),
    ...(customers.length ? { customers } : {}),
    // A private anchor (a leisure night appended) beside evidenced customer days: proposed
    // as "gemischt" with no category preset (owner, 2026-12-01).
    ...(allBusiness ? { purpose: "business" as const } : evidenced ? { mixed: true as const } : {}),
  };
}

/** The verdict on one candidate under the account's purpose switches. */
export function judgeCandidate(c: Candidate, ctx: GateContext): GateVerdict {
  const anchors = c.members.filter(isAnchor);
  const backing = evidenceIn(c, ctx.evidence);
  const allBusiness = anchors.length > 0 && anchors.every((a) => a.purpose === "business");
  const business = backing.length > 0 || allBusiness;
  const { business: biz, private: priv } = ctx.purposes;

  if (!business && ctx.calendarUnknown) return { show: true, meta: null };
  if (!business) return priv.enabled ? { show: true, meta: null } : hide("private");
  if (!biz.enabled) return hide("business");
  if (biz.requireEvidence && backing.length === 0)
    return priv.enabled || ctx.calendarUnknown ? { show: true, meta: null } : hide("noEvidence");
  // A day visit is no trip: a place visit, which the visit suggestion already asks about.
  if (c.newTrip && backedNights(c, ctx.travTrackNights) === 0) return { show: false, hidden: null };
  return { show: true, meta: businessMeta(c, backing, anchors, ctx.language) };
}

const hide = (reason: HiddenReason): GateVerdict => ({ show: false, hidden: reason });

export const emptyHidden = (): HiddenCounts => ({ business: 0, private: 0, noEvidence: 0 });

/** An engine proposal with the gate's verdict applied: the business decoration, or none. */
export function decorate(p: TripSuggestion, meta: PurposeMeta | null): TripSuggestion {
  const { purpose: _purpose, ...rest } = p;
  if (!meta) return rest;
  return { ...rest, ...meta };
}
