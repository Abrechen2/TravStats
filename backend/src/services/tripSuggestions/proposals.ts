import { createHash } from "crypto";

import { contentKey } from "./contentKey";
import { rankDestinations, type DestinationEvidence } from "../../routes/trips/entrySuggestions";
import { haversineKm } from "../../shared/geo/haversine";
import {
  AWAY_KM,
  MIN_NEW_TRIP_ENTRIES,
  MIN_NIGHTS_AWAY,
  TRIP_DERIVED_WINDOW_MAX_DAYS,
  TRIP_LINK_REACH_DAYS,
  TRIP_PLAUSIBLE_KM,
  TRIP_WINDOW_PAD_DAYS,
  isMaterialChange,
} from "../../shared/tripSuggestionRules";
import { addDays, dayDiff } from "./time";
import type { Absence } from "./absences";
import {
  familyOf,
  homeSignature,
  judgeSpan,
  overlapDays,
  spanDays,
  type SpanDecision,
} from "./rejectionMemory";
import type {
  HomeAt,
  LinkableDomain,
  PresenceEntry,
  SuggestionKind,
  SuggestionMember,
  TripContext,
  TripSuggestion,
} from "./types";

/**
 * From absences to proposals: a new trip, entries that belong to a trip the
 * account already has, or a trip that the entries would stretch.
 *
 * It proposes. It never writes — accepting is `accept.ts`, one transaction the
 * user starts.
 */

/** A previous answer, as `engine.ts` loads it. */
export interface AnsweredProposal {
  kind: SuggestionKind;
  fingerprint: string;
  targetId: string | null;
  memberKeys: readonly string[];
  /** Aligned with `memberKeys`; missing or empty on rows older than the column. */
  memberContentKeys?: readonly string[];
  /** Missing on fixtures older than v2: read as accepted-or-dismissed alike, the old rule. */
  status?: "accepted" | "dismissed";
  /** The answered days (v2); null on older rows — derived from the members then. */
  startDay?: string | null;
  endDay?: string | null;
  homeSignature?: string | null;
  /** UTC day of the answer. */
  decidedDay?: string | null;
  /**
   * `engine` | `travtrack` | `declined`. A `declined` answer (members unticked
   * on accept) keeps the member-set rule only: its days are the trip just made.
   */
  source?: string;
  /** What accepting created — tells an old unticked-member answer by its trip. */
  createdTripId?: string | null;
}

/** What the rejection memory needs beyond the answers (`rejectionMemory.ts`). */
export interface MemoryContext {
  today: string;
  quietDays: number;
  homeAt: HomeAt;
  entries: readonly PresenceEntry[];
}

const minDay = (a: string, b: string): string => (a < b ? a : b);
const maxDay = (a: string, b: string): string => (a > b ? a : b);

/** Stable id: kind, target and the sorted member set. */
export function proposalId(
  kind: SuggestionKind,
  targetId: string | null,
  memberKeys: readonly string[]
): string {
  const digest = createHash("sha1")
    .update([...memberKeys].sort().join("|"))
    .digest("hex")
    .slice(0, 16);
  return `${kind}:${targetId ?? "-"}:${digest}`;
}

function toMember(entry: PresenceEntry): SuggestionMember {
  return {
    key: entry.key,
    domain: entry.domain as LinkableDomain,
    id: entry.id,
    label: entry.label,
    // Only where set, so a lodging member keeps the shape older clients know.
    ...(entry.operator ? { operator: entry.operator } : {}),
    ...(entry.airlineIata ? { airlineIata: entry.airlineIata } : {}),
    startDay: entry.startDay,
    endDay: entry.endDay,
    planned: entry.state === "planned",
  };
}

/**
 * The destination's name, from the AWAY ends of the members only — a return
 * flight's arrival city is home and would otherwise outvote the hotel. The
 * ranking is the trip form's (`rankDestinations`): most frequent city, and a
 * country once two of its cities are named.
 */
export function destinationOf(entries: readonly PresenceEntry[], homeAt: HomeAt): string | null {
  const evidence: DestinationEvidence[] = [];
  for (const entry of entries) {
    if (!entry.pointCities) {
      evidence.push({ city: entry.city, country: entry.country });
      continue;
    }
    entry.points.forEach((point, i) => {
      const home = homeAt(point.day);
      if (home !== null && haversineKm(home, point) <= AWAY_KM) return;
      evidence.push({ city: entry.pointCities?.[i] ?? null, country: entry.country });
    });
  }
  return rankDestinations(evidence, 1)[0] ?? null;
}

interface TripSpan {
  startDay: string;
  endDay: string;
  /** Whether the span may serve as a date window (`TRIP_DERIVED_WINDOW_MAX_DAYS`). */
  window: boolean;
}

/**
 * Whether a linked entry speaks for its trip's window and reach. A trip with
 * dates of its own listens only to entries within `TRIP_LINK_REACH_DAYS` of
 * them; a trip without dates has nothing to measure against, so everything
 * linked counts (its derived span is capped by `TRIP_DERIVED_WINDOW_MAX_DAYS`).
 */
function countsForTrip(entry: PresenceEntry, trip: TripContext | undefined): boolean {
  const start = trip?.startDay ?? trip?.endDay;
  const end = trip?.endDay ?? trip?.startDay;
  if (!start || !end) return true;
  // The whole entry must lie inside the widened dates: a journey that merely
  // ends in the trip but starts years earlier is the same wrong date.
  return (
    entry.startDay >= addDays(start, -TRIP_LINK_REACH_DAYS) &&
    entry.endDay <= addDays(end, TRIP_LINK_REACH_DAYS)
  );
}

/** What a trip already holds, for the plausibility checks: where, and in which countries. */
export interface TripReach {
  points: PresenceEntry["points"][number][];
  countries: Set<string>;
}

/** The reach of every trip, from the linked entries that count for it. */
export function tripReaches(
  trips: readonly TripContext[],
  entries: readonly PresenceEntry[],
  homeAt: HomeAt
): Map<string, TripReach> {
  const tripById = new Map(trips.map((t) => [t.id, t]));
  const out = new Map<string, TripReach>();
  for (const e of entries) {
    if (!e.tripId || !countsForTrip(e, tripById.get(e.tripId))) continue;
    const reach = out.get(e.tripId) ?? { points: [], countries: new Set<string>() };
    // Home is no place the trip was at: the ride back ends there, and the next
    // trip starts from there.
    reach.points.push(...awayPoints(e.points, homeAt));
    if (e.country) reach.countries.add(e.country.trim().toLowerCase());
    out.set(e.tripId, reach);
  }
  return out;
}

/** The points that are not home — a ride's home end proves nothing about where the trip was. */
function awayPoints(
  points: readonly PresenceEntry["points"][number][],
  homeAt: HomeAt
): PresenceEntry["points"][number][] {
  return points.filter((p) => {
    const home = homeAt(p.day);
    return home === null || haversineKm(home, p) > AWAY_KM;
  });
}

/** Some point lies within `TRIP_PLAUSIBLE_KM` of something the trip holds. */
function nearReach(reach: TripReach, points: readonly PresenceEntry["points"][number][]): boolean {
  return points.some((p) => reach.points.some((r) => haversineKm(r, p) <= TRIP_PLAUSIBLE_KM));
}

/**
 * Whether an absence may be offered to a trip by its dates alone. A trip that
 * holds no located entry has nothing to compare with and matches by its own
 * dates, or an empty planned trip would never get its entries. Otherwise the
 * absence must be near something the trip holds, or in a country both sides know.
 */
function plausibleFor(absence: Absence, reach: TripReach | undefined, homeAt: HomeAt): boolean {
  if (!reach || reach.points.length === 0) return true;
  if (
    nearReach(
      reach,
      awayPoints(
        absence.entries.flatMap((e) => e.points),
        homeAt
      )
    )
  )
    return true;
  return absence.entries.some(
    (e) => e.country && reach.countries.has(e.country.trim().toLowerCase())
  );
}

/** A trip's span: its own dates, widened by the entries linked to it that count (`countsForTrip`). */
export function tripSpans(
  trips: readonly TripContext[],
  entries: readonly PresenceEntry[]
): Map<string, TripSpan> {
  const spans = new Map<string, TripSpan>();
  const ownDates = new Set(trips.filter((t) => t.startDay || t.endDay).map((t) => t.id));
  const widen = (id: string, start: string, end: string): void => {
    const seen = spans.get(id);
    const startDay = seen ? minDay(seen.startDay, start) : start;
    const endDay = seen ? maxDay(seen.endDay, end) : end;
    spans.set(id, {
      startDay,
      endDay,
      window: ownDates.has(id) || dayDiff(startDay, endDay) <= TRIP_DERIVED_WINDOW_MAX_DAYS,
    });
  };
  for (const trip of trips) {
    const start = trip.startDay ?? trip.endDay;
    const end = trip.endDay ?? trip.startDay;
    if (start && end) widen(trip.id, start, end);
  }
  const known = new Set(trips.map((t) => t.id));
  const tripById = new Map(trips.map((t) => [t.id, t]));
  for (const entry of entries) {
    if (!entry.tripId || !known.has(entry.tripId)) continue;
    if (!countsForTrip(entry, tripById.get(entry.tripId))) continue;
    widen(entry.tripId, entry.startDay, entry.endDay);
  }
  return spans;
}

/** The existing trip an absence belongs to, if any: the one it shares entries or days with most. */
function tripFor(
  absence: Absence,
  spans: Map<string, TripSpan>,
  reaches: ReadonlyMap<string, TripReach>,
  tripById: ReadonlyMap<string, TripContext>,
  homeAt: HomeAt
): string | null {
  const byMembers = new Map<string, number>();
  for (const entry of absence.entries) {
    // An entry the trip does not listen to (a wrong date) is no vote for it.
    if (
      entry.tripId &&
      spans.has(entry.tripId) &&
      countsForTrip(entry, tripById.get(entry.tripId))
    ) {
      byMembers.set(entry.tripId, (byMembers.get(entry.tripId) ?? 0) + 1);
    }
  }
  const ranked = [...byMembers.entries()].sort((a, b) => b[1] - a[1]);
  if (ranked.length > 0) return ranked[0][0];

  let best: { id: string; days: number } | null = null;
  for (const [id, span] of spans) {
    if (!span.window || !plausibleFor(absence, reaches.get(id), homeAt)) continue;
    const window = {
      startDay: addDays(span.startDay, -TRIP_WINDOW_PAD_DAYS),
      endDay: addDays(span.endDay, TRIP_WINDOW_PAD_DAYS),
    };
    const days = overlapDays(window, absence);
    if (days > 0 && (best === null || days > best.days)) best = { id, days };
  }
  return best?.id ?? null;
}

function base(
  kind: SuggestionKind,
  targetId: string | null,
  members: readonly PresenceEntry[],
  homeAt: HomeAt
): Pick<TripSuggestion, "id" | "kind" | "planned" | "destination" | "members" | "purpose"> {
  const business = members.length > 0 && members.every((m) => m.purpose === "business");
  return {
    id: proposalId(
      kind,
      targetId,
      members.map((m) => m.key)
    ),
    kind,
    planned: members.every((m) => m.state === "planned"),
    destination: destinationOf(members, homeAt),
    members: [...members].sort((a, b) => a.startDay.localeCompare(b.startDay)).map(toMember),
    ...(business ? { purpose: "business" as const } : {}),
  };
}

/** Share of a span's days that the account's trips already cover. */
export function coveredShare(
  span: { startDay: string; endDay: string },
  spans: Iterable<{ startDay: string; endDay: string }>
): number {
  const days = spanDays(span);
  const covered = new Set<number>();
  for (const s of spans) {
    const n = overlapDays(s, span);
    if (n === 0) continue;
    const from = s.startDay > span.startDay ? s.startDay : span.startDay;
    const offset = dayDiff(span.startDay, from);
    for (let i = 0; i < n; i++) covered.add(offset + i);
  }
  return covered.size / days;
}

/** Trips covering more than this share of a candidate's days already hold it. */
export const COVERED_SHARE = 0.5;

/** New-trip, assign and extend proposals for every absence. */
export function proposalsFromAbsences(
  absences: readonly Absence[],
  trips: readonly TripContext[],
  entries: readonly PresenceEntry[],
  homeAt: HomeAt
): TripSuggestion[] {
  const spans = tripSpans(trips, entries);
  const reaches = tripReaches(trips, entries, homeAt);
  const tripById = new Map(trips.map((t) => [t.id, t]));
  const out: TripSuggestion[] = [];

  for (const absence of absences) {
    const tripless = absence.entries.filter((e) => e.linkable && e.tripId === null);
    if (tripless.length === 0) continue;
    const signals = [...absence.signals].sort();
    const tripId = tripFor(absence, spans, reaches, tripById, homeAt);

    if (tripId !== null) {
      const span = spans.get(tripId)!;
      const window = {
        startDay: addDays(span.startDay, -TRIP_WINDOW_PAD_DAYS),
        endDay: addDays(span.endDay, TRIP_WINDOW_PAD_DAYS),
      };
      const stretches = tripless.some(
        (e) => e.startDay < window.startDay || e.endDay > window.endDay
      );
      const kind = stretches ? "extend" : "assign";
      const startDay = tripless.map((e) => e.startDay).reduce(minDay);
      const endDay = tripless.map((e) => e.endDay).reduce(maxDay);
      out.push({
        ...base(kind, tripId, tripless, homeAt),
        startDay,
        endDay,
        nights: absence.nights,
        signals,
        zoneUnknown: absence.entries.filter((e) => e.zoneUnknown).length,
        trip: tripById.get(tripId),
        ...(stretches && {
          newSpan: {
            startDay: minDay(span.startDay, startDay),
            endDay: maxDay(span.endDay, endDay),
          },
        }),
      });
      continue;
    }

    if (absence.nights < MIN_NIGHTS_AWAY || tripless.length < MIN_NEW_TRIP_ENTRIES) continue;
    out.push({
      ...base("new_trip", null, tripless, homeAt),
      startDay: absence.startDay,
      endDay: absence.endDay,
      nights: absence.nights,
      signals,
      zoneUnknown: absence.entries.filter((e) => e.zoneUnknown).length,
    });
  }
  return out;
}

/**
 * Trip-less entries no absence could place — home unknown for their days —
 * that sit inside a trip's window AND within reach of something the trip
 * already holds. Without the distance check every entry in the same fortnight
 * as a trip would be offered to it.
 */
export function proposalsByWindow(
  unplaced: readonly PresenceEntry[],
  trips: readonly TripContext[],
  entries: readonly PresenceEntry[],
  homeAt: HomeAt
): TripSuggestion[] {
  const spans = tripSpans(trips, entries);
  const tripById = new Map(trips.map((t) => [t.id, t]));
  const reaches = tripReaches(trips, entries, homeAt);
  const byTrip = new Map<string, PresenceEntry[]>();
  for (const entry of unplaced) {
    if (!entry.linkable || entry.tripId !== null) continue;
    for (const [tripId, span] of spans) {
      if (!span.window) continue;
      const start = addDays(span.startDay, -TRIP_WINDOW_PAD_DAYS);
      const end = addDays(span.endDay, TRIP_WINDOW_PAD_DAYS);
      if (entry.startDay < start || entry.endDay > end) continue;
      const reach = reaches.get(tripId);
      if (!reach || !nearReach(reach, entry.points)) continue;
      byTrip.set(tripId, [...(byTrip.get(tripId) ?? []), entry]);
      break;
    }
  }
  return [...byTrip.entries()].map(([tripId, members]) => ({
    ...base("assign", tripId, members, homeAt),
    startDay: members.map((e) => e.startDay).reduce(minDay),
    endDay: members.map((e) => e.endDay).reduce(maxDay),
    nights: null,
    signals: [],
    zoneUnknown: members.filter((e) => e.zoneUnknown).length,
    trip: tripById.get(tripId),
  }));
}

/** The days an answer covered: stored, or derived from the members still in the logbook. */
function answeredSpan(
  a: AnsweredProposal,
  byKey: ReadonlyMap<string, PresenceEntry>
): { startDay: string; endDay: string } | null {
  if (a.startDay && a.endDay) return { startDay: a.startDay, endDay: a.endDay };
  const days: string[] = [];
  a.memberKeys.forEach((key, i) => {
    const entry = byKey.get(key);
    if (entry) {
      days.push(entry.startDay, entry.endDay);
      return;
    }
    // A content key carries the member's day: `domain|day|label`.
    const day = a.memberContentKeys?.[i]?.split("|")[1];
    if (day && /^\d{4}-\d{2}-\d{2}$/.test(day)) days.push(day);
  });
  if (days.length === 0) return null;
  days.sort();
  return { startDay: days[0], endDay: days[days.length - 1] };
}

/**
 * The dismissals that speak by their days. An unticked-member answer does not
 * (`source: declined`), nor — for rows older than that marker — a dismissed
 * link to a trip an accepted answer created: both are the trip just made.
 */
export function spanDecisions(
  answered: readonly AnsweredProposal[],
  entries: readonly PresenceEntry[]
): Map<AnsweredProposal, SpanDecision> {
  const byKey = new Map(entries.map((e) => [e.key, e]));
  const created = new Set(
    answered.flatMap((a) =>
      a.status === "accepted" ? [a.createdTripId, a.targetId].filter((id) => !!id) : []
    )
  );
  const out = new Map<AnsweredProposal, SpanDecision>();
  for (const a of answered) {
    if (a.status !== "dismissed" || a.source === "declined") continue;
    if (a.kind === "assign" && !a.startDay && a.targetId && created.has(a.targetId)) continue;
    const span = answeredSpan(a, byKey);
    if (!span) continue;
    out.set(a, {
      family: familyOf(a.kind),
      targetId: a.targetId,
      ...span,
      decidedDay: a.decidedDay ?? "0000-01-01",
      homeSignature: a.homeSignature ?? null,
    });
  }
  return out;
}

/** The pre-v2 rule: same family and an unchanged member set (or the same place visit). */
function answeredByMembers(p: TripSuggestion, a: AnsweredProposal): boolean {
  // A member whose id is new but whose content matches an answered one
  // (deleted and re-imported) counts as that answered member.
  const byContent = new Map<string, string>();
  (a.memberContentKeys ?? []).forEach((ck, i) => {
    const key = a.memberKeys[i];
    if (key !== undefined) byContent.set(ck, key);
  });
  const keys = p.members.map(
    (m) => byContent.get(contentKey(m.domain, m.startDay, m.label)) ?? m.key
  );
  if (p.kind === "place_visit" || a.kind === "place_visit") return a.fingerprint === p.id;
  const sameFamily =
    (p.kind === "new_trip" && a.kind === "new_trip") ||
    (p.kind !== "new_trip" && a.kind !== "new_trip" && a.targetId === (p.trip?.id ?? null));
  return sameFamily && a.memberKeys.length > 0 && !isMaterialChange(a.memberKeys, keys);
}

/**
 * Drop what the user already answered.
 *
 * A dismissal with days (stored, or derived from its members) is judged by the
 * rejection memory (`rejectionMemory.ts`): any trip candidate overlapping it by
 * a day stays quiet unless it has grown past double — then it comes back once,
 * `expanded`. A place visit is judged the same way, per place. Everything else
 * — accepted answers, unticked members, rows whose days cannot be told — keeps
 * the member-set rule: a trip proposal by FAMILY and member overlap
 * (`isMaterialChange`), a place visit by its id. Accepted answers count there
 * too: a user who accepted a trip and then deleted it has answered twice.
 */
export function withoutAnswered(
  proposals: readonly TripSuggestion[],
  answered: readonly AnsweredProposal[],
  memory: MemoryContext | null = null
): TripSuggestion[] {
  const bySpan = spanDecisions(answered, memory?.entries ?? []);
  const spans = [...bySpan.values()];
  const rest = answered.filter((a) => !bySpan.has(a));
  const today = memory?.today ?? "9999-12-31";
  const quietDays = memory?.quietDays ?? 0;
  const out: TripSuggestion[] = [];
  for (const p of proposals) {
    const verdict = judgeSpan(
      {
        family: familyOf(p.kind),
        targetId: p.place?.id ?? null,
        startDay: p.startDay,
        endDay: p.endDay,
        homeSignature: homeSignature(memory?.homeAt(p.startDay) ?? null),
      },
      spans,
      today,
      quietDays
    );
    if (verdict === "suppressed") continue;
    if (rest.some((a) => answeredByMembers(p, a))) continue;
    out.push(verdict === "expanded" ? { ...p, expanded: true } : p);
  }
  return out;
}
