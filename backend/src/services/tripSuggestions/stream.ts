import { prisma } from "../../db";
import { parseTripEvidence } from "../locationEvidence/trips/evidence";
import { readPurposes, readSuggestionSwitches } from "../settings/suggestionSwitches";
import { tripNameLanguageOf } from "../trip/tripGrouping";
import { loadTrips, readUserScope, resolveHome } from "./context";
import { computeTripSuggestions, loadAnswered, type EngineResult } from "./engine";
import { COVERED_SHARE, coveredShare, spanDecisions, tripSpans } from "./proposals";
import { clampQuietDays, homeSignature, judgeSpan, overlapDays } from "./rejectionMemory";
import { loadPurposeEvidence, type EvidenceRange } from "./purposeEvidence";
import {
  decorate,
  emptyHidden,
  judgeCandidate,
  type GateContext,
  type HiddenCounts,
  type PurposeMeta,
} from "./purposeGate";
import { addDays, todayIn } from "./time";
import type { PresenceEntry, TripSuggestion } from "./types";

/**
 * One candidate stream (trip suggestions v2): the engine's proposals and the
 * TravTrack sweep's pending trip questions, merged before anything is shown.
 *
 * The two used to ask independently — a TravTrack period the engine had
 * already proposed (or the user had already rejected there) came back as a
 * second card, and neither honoured the other's answers. Here a TravTrack row
 * is shown only if the shared rejection memory lets it through, if existing
 * trips cover at most half its days, and if no engine proposal already covers
 * any of its days (the engine's has entries to link; it wins). Of what
 * survives, at most `MAX_OPEN_CARDS` are open at a time, newest first: the
 * owner asked for an inbox that never nags.
 *
 * Off (`tripSuggestionsEnabled`), the stream is `null`: nothing is computed,
 * and the pending TravTrack rows stay stored but hidden.
 */

export const MAX_OPEN_CARDS = 3;

/**
 * Noise rule (owner 2026-12-05, "too many trip suggestions"): a proposal that only links place
 * visits to an existing trip (assign/extend, every member a place) and ended more than this many
 * days ago is housekeeping, not a trip. It never takes one of the open cards or the badge; it is
 * counted (`older`) and listed only by "Alle anzeigen", where it can be answered or rejected in
 * bulk. Measured on the owner's account: 47 of 52 candidates, all from 2006–2024. New trips and
 * anything with a flight, ride, stay or tour stay in the stream at any age.
 */
export const OLDER_LINK_DAYS = 365;

export function isOlderLink(p: TripSuggestion, today: string): boolean {
  return (
    (p.kind === "assign" || p.kind === "extend") &&
    p.members.length > 0 &&
    p.members.every((m) => m.domain === "place") &&
    p.endDay < addDays(today, -OLDER_LINK_DAYS)
  );
}

export interface TripCardStream {
  /** The engine's proposals among the open cards. */
  engine: TripSuggestion[];
  /** The TravTrack trip questions among the open cards. */
  travTrackIds: Set<string>;
  /** Candidates that survived the merge, before the cap (older links not counted). */
  total: number;
  /** Older place-only links (`isOlderLink`) kept out of the open cards. */
  older: number;
  home: EngineResult["home"];
  truncated: boolean;
  /**
   * Candidates the purpose switches hid (spec 2026-12-01) among those the merge would
   * otherwise keep — counted, so a card never silently goes missing.
   */
  hidden: HiddenCounts;
  /** The business decoration of the open TravTrack questions, by id. */
  travTrackMeta: Map<string, PurposeMeta>;
}

interface TravTrackRow {
  id: string;
  fromDay: string;
  toDay: string;
  /** The sweep re-asked a rejected period that grew past double ("erweitert"). */
  expanded?: boolean;
  /** Nights TravTrack saw away; absent on a question of an older build. */
  nights?: string[];
  /** The trip a `trip.extend` question widens; null for a new trip. */
  tripId?: string | null;
}

async function pendingTravTrackTrips(userId: string): Promise<TravTrackRow[]> {
  const rows = await prisma.locationSuggestion.findMany({
    where: { userId, kind: "trip", status: { in: ["pending", "accepting"] } },
    select: { id: true, evidence: true },
  });
  return rows.flatMap((r) => {
    const e = parseTripEvidence(r.evidence);
    return e
      ? [
          {
            id: r.id,
            fromDay: e.fromDay,
            toDay: e.toDay,
            expanded: e.expanded,
            nights: e.nights,
            tripId: e.tripId,
          },
        ]
      : [];
  });
}

/** The merge itself, pure: what of `travTrack` survives next to `engine`, and the cap. */
export function mergeStream(input: {
  engine: readonly TripSuggestion[];
  travTrack: readonly TravTrackRow[];
  tripSpans: Iterable<{ startDay: string; endDay: string }>;
  isRejected: (span: { startDay: string; endDay: string }, expanded: boolean) => boolean;
  cap?: number;
}): { engine: TripSuggestion[]; travTrackIds: Set<string>; total: number } {
  const spans = [...input.tripSpans];
  const tripCards = input.engine.filter((p) => p.kind !== "place_visit");
  const travTrack = input.travTrack.filter((row) => {
    const span = { startDay: row.fromDay, endDay: row.toDay };
    if (input.isRejected(span, row.expanded === true)) return false;
    if (coveredShare(span, spans) > COVERED_SHARE) return false;
    return !tripCards.some((p) => overlapDays(p, span) > 0);
  });
  const merged = [
    ...input.engine.map((p) => ({ day: p.startDay, engine: p, id: null as string | null })),
    ...travTrack.map((r) => ({ day: r.fromDay, engine: null, id: r.id })),
  ].sort((a, b) => b.day.localeCompare(a.day));
  const open = merged.slice(0, input.cap ?? MAX_OPEN_CARDS);
  return {
    engine: open.flatMap((c) => (c.engine ? [c.engine] : [])),
    travTrackIds: new Set(open.flatMap((c) => (c.id ? [c.id] : []))),
    total: merged.length,
  };
}

/**
 * The account's cut-off (`tripSuggestions.notBefore`, owner 2026-12-11): no suggestion about days
 * before it. Applied FIRST — before the range, the calendar read, the merge and the counts — so the
 * list, the badge, "Alle anzeigen" and an answer all see the same set, and a cut candidate is not
 * counted as hidden by purpose. A candidate is cut when it ENDS before the day; one that reaches
 * the day stays whole.
 */
export function cutBefore<T>(
  items: readonly T[],
  endOf: (item: T) => string,
  notBefore: string | null
): T[] {
  return notBefore ? items.filter((item) => endOf(item) >= notBefore) : [...items];
}

/** The stored column as `YYYY-MM-DD` (null: no cut-off). */
export function notBeforeDay(column: Date | null): string | null {
  return column ? column.toISOString().slice(0, 10) : null;
}

/** The span of days the candidates cover, for the calendar read (null: no candidate). */
export function rangeOf(
  spans: readonly { startDay: string; endDay: string }[]
): EvidenceRange | null {
  if (spans.length === 0) return null;
  const starts = spans.map((s) => s.startDay).sort();
  const ends = spans.map((s) => s.endDay).sort();
  return { fromDay: starts[0], toDay: ends[ends.length - 1] };
}

/** The account's purpose switches, its business evidence and its name language. */
export async function loadGateContext(
  userId: string,
  purposesValue: unknown,
  travTrackNights: ReadonlySet<string>,
  range: EvidenceRange | null = null
): Promise<GateContext> {
  const [{ evidence, calendarUnavailable }, settings] = await Promise.all([
    loadPurposeEvidence(userId, range),
    prisma.userSettings.findUnique({ where: { userId }, select: { data: true } }),
  ]);
  return {
    purposes: readPurposes(purposesValue),
    evidence,
    calendarUnknown: calendarUnavailable !== null,
    travTrackNights,
    language: tripNameLanguageOf(settings?.data),
  };
}

type EngineVerdict = { proposal: TripSuggestion; hidden: keyof HiddenCounts | null };

/**
 * The engine's proposals under the purpose switches: shown ones decorated, hidden ones
 * with their reason (null: no reason to count — a business day visit is no trip).
 * A place-visit proposal is not a trip and passes untouched.
 */
export function gateEngine(
  suggestions: readonly TripSuggestion[],
  entries: readonly PresenceEntry[],
  ctx: GateContext
): { shown: TripSuggestion[]; dropped: EngineVerdict[] } {
  const byKey = new Map(entries.map((e) => [e.key, e]));
  const shown: TripSuggestion[] = [];
  const dropped: EngineVerdict[] = [];
  for (const p of suggestions) {
    if (p.kind === "place_visit") {
      shown.push(p);
      continue;
    }
    const members = p.members.flatMap((m) => byKey.get(m.key) ?? []);
    const verdict = judgeCandidate(
      { startDay: p.startDay, endDay: p.endDay, members, newTrip: p.kind === "new_trip" },
      ctx
    );
    if (verdict.show) shown.push(decorate(p, verdict.meta));
    else dropped.push({ proposal: p, hidden: verdict.hidden });
  }
  return { shown, dropped };
}

/** The engine's proposals an answer may name: the gated, decorated ones (null: master off). */
export async function gatedEngineSuggestions(userId: string): Promise<TripSuggestion[] | null> {
  const switches = await readSuggestionSwitches(userId);
  if (!switches.tripSuggestionsEnabled) return null;
  const notBefore = notBeforeDay(switches.tripSuggestionNotBefore);
  const [result, allRows] = await Promise.all([
    computeTripSuggestions(userId),
    pendingTravTrackTrips(userId),
  ]);
  const rows = cutBefore(allRows, (r) => r.toDay, notBefore);
  const suggestions = cutBefore(result.suggestions, (p) => p.endDay, notBefore);
  const ctx = await loadGateContext(
    userId,
    switches.tripSuggestionPurposes,
    new Set(rows.flatMap((r) => r.nights ?? [])),
    rangeOf(suggestions)
  );
  return gateEngine(suggestions, result.entries, ctx).shown;
}

/** One TravTrack question under the purpose switches; only its own nights back it. */
function judgeTravTrackRow(row: TravTrackRow, ctx: GateContext) {
  return judgeCandidate(
    { startDay: row.fromDay, endDay: row.toDay, members: [], newTrip: !row.tripId },
    // A question of an older build carries no nights: none are backed.
    { ...ctx, travTrackNights: new Set(row.nights ?? []) }
  );
}

/**
 * The business decoration of one open TravTrack question, judged fresh at answer time
 * (null: not a shown business card). Accepting it as a new trip presets the category
 * only when this says `purpose: business` — a mixed one leaves it to the user.
 */
export async function travTrackQuestionPurpose(
  userId: string,
  id: string
): Promise<PurposeMeta | null> {
  const switches = await readSuggestionSwitches(userId);
  if (!switches.tripSuggestionsEnabled) return null;
  const row = (await pendingTravTrackTrips(userId)).find((r) => r.id === id);
  if (!row) return null;
  const ctx = await loadGateContext(userId, switches.tripSuggestionPurposes, new Set(), {
    fromDay: row.fromDay,
    toDay: row.toDay,
  });
  const verdict = judgeTravTrackRow(row, ctx);
  return verdict.show ? verdict.meta : null;
}

/**
 * `all: false` (default): the inbox's stream — at most `MAX_OPEN_CARDS` open cards, older links
 * left out. `all: true`: "Alle anzeigen" — every candidate the merge keeps, older links appended
 * flagged `older`, so the user can review the whole set and answer it in bulk.
 */
export async function openTripCards(
  userId: string,
  options: { all?: boolean } = {}
): Promise<TripCardStream | null> {
  const switches = await readSuggestionSwitches(userId);
  if (!switches.tripSuggestionsEnabled) return null;
  const [result, allRows, answered, trips, scope, home] = await Promise.all([
    computeTripSuggestions(userId),
    pendingTravTrackTrips(userId),
    loadAnswered(userId),
    loadTrips(userId),
    readUserScope(userId),
    resolveHome(userId),
  ]);
  const notBefore = notBeforeDay(switches.tripSuggestionNotBefore);
  const rows = cutBefore(allRows, (r) => r.toDay, notBefore);
  const suggestions = cutBefore(result.suggestions, (p) => p.endDay, notBefore);
  const ctx = await loadGateContext(
    userId,
    switches.tripSuggestionPurposes,
    new Set(rows.flatMap((r) => r.nights ?? [])),
    rangeOf([...suggestions, ...rows.map((r) => ({ startDay: r.fromDay, endDay: r.toDay }))])
  );
  const engine = gateEngine(suggestions, result.entries, ctx);
  const travTrackMeta = new Map<string, PurposeMeta>();
  const travTrackHidden = new Map<string, keyof HiddenCounts | null>();
  for (const row of rows) {
    const verdict = judgeTravTrackRow(row, ctx);
    if (!verdict.show) travTrackHidden.set(row.id, verdict.hidden);
    else if (verdict.meta) travTrackMeta.set(row.id, verdict.meta);
  }
  const today = todayIn(scope.profileZone);
  const quietDays = clampQuietDays(switches.tripSuggestionQuietDays);
  const decisions = [...spanDecisions(answered, result.entries).values()];
  const mergeInput = {
    // Own dates widened by linked entries; a dateless trip whose entries reach
    // across years is no window and covers nothing.
    tripSpans: [...tripSpans(trips, result.entries).values()].filter((s) => s.window),
    // The sweep marks a question it re-asked as expanded; only such a question
    // may pass an "expanded" verdict, every other needs a clean one.
    isRejected: (span: { startDay: string; endDay: string }, expanded: boolean) => {
      const verdict = judgeSpan(
        {
          family: "trip",
          targetId: null,
          ...span,
          homeSignature: homeSignature(home.homeAt(span.startDay)),
        },
        decisions,
        today,
        quietDays
      );
      return verdict === "suppressed" || (verdict === "expanded" && !expanded);
    },
  };
  // What the merge would keep without the purpose switches: the hidden ones among them
  // are counted, the rest of the merge runs on what the switches let through.
  const ungated = mergeStream({
    ...mergeInput,
    engine: suggestions,
    travTrack: rows,
    cap: Number.POSITIVE_INFINITY,
  });
  const hidden = emptyHidden();
  const engineHidden = new Map(engine.dropped.map((d) => [d.proposal.id, d.hidden]));
  for (const p of ungated.engine) {
    const reason = engineHidden.get(p.id);
    if (reason) hidden[reason]++;
  }
  for (const id of ungated.travTrackIds) {
    const reason = travTrackHidden.get(id);
    if (reason) hidden[reason]++;
  }
  const older = engine.shown.filter((p) => isOlderLink(p, today));
  const merged = mergeStream({
    ...mergeInput,
    engine: engine.shown.filter((p) => !isOlderLink(p, today)),
    travTrack: rows.filter((r) => !travTrackHidden.has(r.id)),
    cap: options.all ? Number.POSITIVE_INFINITY : MAX_OPEN_CARDS,
  });
  // An older link stays out of the merge: it links existing entries to an existing trip, so it
  // never stands in for a TravTrack question over new days.
  return {
    ...merged,
    engine: options.all
      ? [...merged.engine, ...older.map((p) => ({ ...p, older: true as const }))]
      : merged.engine,
    older: older.length,
    home: result.home,
    truncated: result.truncated,
    hidden,
    travTrackMeta: new Map([...travTrackMeta].filter(([id]) => merged.travTrackIds.has(id))),
  };
}
