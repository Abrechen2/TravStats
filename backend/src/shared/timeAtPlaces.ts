/**
 * Time at places — the one home of the counting rules
 * (docs/superpowers/specs/2026-11-29-time-at-places.md).
 *
 * Pure: no database, no zone lookup. The caller hands in the privacy-safe,
 * best-source fixes and the candidates a session may belong to; this file
 * decides what a session is, who it belongs to, how its measured time splits
 * into days and when a figure must abstain. Nothing here assumes time the
 * phone did not measure: a silence longer than `MAX_GAP_MS` is unknown, even
 * inside one session.
 *
 * Not mirrored to the frontend on purpose: the web renders the server's
 * figures and never recounts them.
 */

import { localDay, toInstant } from "./time/instant";
import { wallClockParts } from "./time/zonedParts";

/** Raised whenever a rule below changes: every stored session and day is rebuilt. */
export const TIME_AT_PLACES_RULE_VERSION = 1;

/** The existing stop baseline: within 50 m for at least 15 minutes. */
export const STOP_RADIUS_M = 50;
export const MIN_DWELL_MS = 15 * 60_000;
/** A session needs at least this many usable fixes — a pass-by is not a stay. */
export const MIN_FIXES = 3;
/** Two fixes further apart than this leave the time between them unmeasured. */
export const MAX_GAP_MS = 10 * 60_000;
/** A session resumes after a silence at the same spot up to this long (overnight); the silence stays unmeasured. */
export const MAX_JOIN_GAP_MS = 12 * 3_600_000;
/** A fix coarser than this cannot establish a session. */
export const MAX_ACCURACY_M = 100;
/** Exit hysteresis: a session ends only after this many fixes outside it … */
export const EXIT_FIXES = 2;
/** … spanning at least this long; a shorter excursion is jitter and stays inside. */
export const EXIT_MIN_MS = 2 * 60_000;
/** A visit counts for a session when its instant lies this close to the session … */
export const VISIT_TIME_SLACK_MS = 30 * 60_000;
/** … and its place this close to the session's centre (plus the fixes' accuracy). */
export const VISIT_DISTANCE_M = 150;
/** Two candidates of one tier closer to each other's distance than this are equally plausible. */
export const CONFLICT_MARGIN_M = 10;
/** A local day counts as measured when at least this much of it was measured at all. */
export const MIN_DAY_COVERED_MS = 3 * 3_600_000;
/** A figure abstains when fewer than this share of its days were measured. */
export const MIN_COVERAGE_SHARE = 0.5;

export type Span = { fromMs: number; untilMs: number };
export type Piece = [number, number];
export type Fix = { tMs: number; lat: number; lon: number; accuracyM: number | null };

export type DerivedSession = {
  fromMs: number;
  untilMs: number;
  lat: number;
  lon: number;
  /** The measured sub-intervals, half-open, in order. */
  pieces: Piece[];
  measuredMs: number;
  fixCount: number;
  medianAccuracyM: number | null;
};

const R = 6_371_008.8;
const rad = (d: number) => (d * Math.PI) / 180;

/** Great-circle distance in metres. */
export function distanceM(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const dφ = rad(b.lat - a.lat);
  const dλ = rad(b.lon - a.lon);
  const h =
    Math.sin(dφ / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dλ / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

const sumPieces = (pieces: readonly Piece[]) => pieces.reduce((s, [a, b]) => s + (b - a), 0);

/** Pieces of consecutive fixes at most `MAX_GAP_MS` apart; a segment edge always ends a piece. */
export function measuredPieces(segments: readonly (readonly { tMs: number }[])[]): Piece[] {
  const out: Piece[] = [];
  for (const seg of segments) {
    let open: Piece | null = null;
    for (let i = 1; i < seg.length; i++) {
      const a = seg[i - 1].tMs;
      const b = seg[i].tMs;
      if (b <= a || b - a > MAX_GAP_MS) {
        if (open) out.push(open);
        open = null;
        continue;
      }
      if (open && open[1] === a) open[1] = b;
      else {
        if (open) out.push(open);
        open = [a, b];
      }
    }
    if (open) out.push(open);
  }
  return out.sort((x, y) => x[0] - y[0]);
}

type Tagged = Fix & { seg: number; anchor: boolean };

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function closeCluster(fixes: Tagged[]): DerivedSession | null {
  const anchors = fixes.filter((f) => f.anchor);
  if (anchors.length < MIN_FIXES) return null;
  const fromMs = fixes[0].tMs;
  const untilMs = fixes[fixes.length - 1].tMs;
  if (untilMs - fromMs < MIN_DWELL_MS) return null;
  const bySeg = new Map<number, Tagged[]>();
  for (const f of fixes) {
    const list = bySeg.get(f.seg);
    if (list) list.push(f);
    else bySeg.set(f.seg, [f]);
  }
  const pieces = measuredPieces([...bySeg.values()]);
  const accuracies = anchors.flatMap((f) => (f.accuracyM === null ? [] : [f.accuracyM]));
  return {
    fromMs,
    untilMs,
    lat: anchors.reduce((s, f) => s + f.lat, 0) / anchors.length,
    lon: anchors.reduce((s, f) => s + f.lon, 0) / anchors.length,
    pieces,
    measuredMs: sumPieces(pieces),
    fixCount: anchors.length,
    medianAccuracyM: median(accuracies),
  };
}

/** The tolerance a fix gets: the stop radius widened by its own accuracy, at most twice the radius. */
const toleranceOf = (f: Fix) => STOP_RADIUS_M + Math.min(f.accuracyM ?? 0, STOP_RADIUS_M);

/**
 * Dwell sessions from the privacy-safe segments. `blocked` are instants a
 * silence must never be joined over (fixes the privacy cut removed, deleted
 * points); `blockedSpans` likewise (deleted ranges, reported pauses).
 */
export function deriveSessions(
  segments: readonly (readonly Fix[])[],
  blocked: readonly number[] = [],
  blockedSpans: readonly Span[] = []
): DerivedSession[] {
  const fixes: Tagged[] = segments
    .flatMap((seg, i) => seg.map((f) => ({ ...f, seg: i, anchor: true })))
    .filter((f) => f.accuracyM === null || f.accuracyM <= MAX_ACCURACY_M)
    .sort((a, b) => a.tMs - b.tMs);
  // Sorted once and searched: a dense week holds ~100k fixes and as many removed instants, and a
  // linear scan per fix kept the event loop busy for seconds (RC incident 2026-11-29).
  const blockedSorted = [...blocked].sort((a, b) => a - b);
  const isBlocked = (a: number, b: number) => {
    let lo = 0;
    let hi = blockedSorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (blockedSorted[mid] <= a) lo = mid + 1;
      else hi = mid;
    }
    return (
      (lo < blockedSorted.length && blockedSorted[lo] < b) ||
      blockedSpans.some((s) => s.fromMs < b && s.untilMs > a)
    );
  };

  const sessions: DerivedSession[] = [];
  let cluster: Tagged[] = [];
  let pending: Tagged[] = [];
  let sumLat = 0;
  let sumLon = 0;
  let n = 0;
  const reset = () => {
    cluster = [];
    pending = [];
    sumLat = sumLon = n = 0;
  };
  const add = (f: Tagged) => {
    cluster.push(f);
    if (f.anchor) {
      sumLat += f.lat;
      sumLon += f.lon;
      n++;
    }
  };
  const close = () => {
    const s = cluster.length ? closeCluster(cluster) : null;
    if (s) sessions.push(s);
  };

  // A deque over one buffer: taking from or putting back at the front of a 100k array is O(n),
  // which made a dense week quadratic. Re-queued fixes were all taken from the queue before, so
  // they always fit in front of `head` again.
  const queue: Tagged[] = [...fixes];
  let head = 0;
  const requeue = (items: Tagged[]) => {
    head -= items.length;
    for (let k = 0; k < items.length; k++) queue[head + k] = items[k];
  };
  while (head < queue.length) {
    const f = queue[head++];
    if (cluster.length === 0) {
      add(f);
      continue;
    }
    const prev = pending.length ? pending[pending.length - 1] : cluster[cluster.length - 1];
    const dt = f.tMs - prev.tMs;
    const centre = { lat: sumLat / n, lon: sumLon / n };
    const inside = distanceM(centre, f) <= toleranceOf(f);
    const joinable =
      (dt <= MAX_GAP_MS && f.seg === prev.seg && !isBlocked(prev.tMs, f.tMs)) ||
      (inside && pending.length === 0 && dt <= MAX_JOIN_GAP_MS && !isBlocked(prev.tMs, f.tMs));
    if (!joinable) {
      close();
      const rest = pending;
      reset();
      // The leftover fixes seed the next cluster in order; `f` follows them.
      requeue([...rest.map((p) => ({ ...p, anchor: true })), f]);
      continue;
    }
    if (inside) {
      // An excursion shorter than the hysteresis was jitter: its fixes keep the time, not the centre.
      for (const p of pending) add({ ...p, anchor: false });
      pending = [];
      add(f);
      continue;
    }
    pending.push(f);
    const span = pending[pending.length - 1].tMs - pending[0].tMs;
    if (pending.length >= EXIT_FIXES && span >= EXIT_MIN_MS) {
      close();
      const rest = pending;
      reset();
      requeue(rest.map((p) => ({ ...p, anchor: true })));
    }
  }
  close();
  return allocateOnce(sessions);
}

/** Clips pieces to `[from, until)`. */
export function clipPieces(pieces: readonly Piece[], fromMs: number, untilMs: number): Piece[] {
  return pieces.flatMap(([a, b]): Piece[] => {
    const lo = Math.max(a, fromMs);
    const hi = Math.min(b, untilMs);
    return hi > lo ? [[lo, hi]] : [];
  });
}

/** Each instant once: a session overlapping the one before it starts where that one ends. */
export function allocateOnce<T extends { fromMs: number; untilMs: number; pieces: Piece[] }>(
  sessions: readonly T[]
): T[] {
  const sorted = [...sessions].sort((a, b) => a.fromMs - b.fromMs);
  const out: T[] = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (!last || s.fromMs >= last.untilMs) {
      out.push(s);
      continue;
    }
    if (s.untilMs <= last.untilMs) continue;
    const pieces = clipPieces(s.pieces, last.untilMs, s.untilMs);
    out.push({ ...s, fromMs: last.untilMs, pieces, measuredMs: sumPieces(pieces) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Attribution

export type FixedPlaceCategory = "home" | "office" | "customer" | "other";
export type Tier = "explicit" | "visit" | "lodging" | "fixedPlace" | "unnamed";

export type CorrectionCandidate = Span & { label: string };
export type VisitCandidate = {
  id: string;
  placeId: string;
  atMs: number;
  lat: number;
  lon: number;
  name: string;
  purpose: string | null;
  purposeKey: string | null;
};
export type StayCandidate = Span & {
  stayId: string;
  lat: number;
  lon: number;
  radiusM: number;
  name: string;
  purpose: string | null;
  purposeKey: string | null;
};
export type FixedPlaceCandidate = {
  id: string;
  category: FixedPlaceCategory;
  name: string;
  lat: number;
  lon: number;
  radiusM: number;
  zone: string | null;
  validFrom: string | null;
  validUntil: string | null;
  /** Whether the place's weekly window holds this instant; absent = no window. */
  inWindow?: (instantMs: number) => boolean;
};
export type TripCandidate = Span & { id: string; category: string | null };

export type Candidates = {
  corrections: readonly CorrectionCandidate[];
  visits: readonly VisitCandidate[];
  stays: readonly StayCandidate[];
  fixedPlaces: readonly FixedPlaceCandidate[];
  trips: readonly TripCandidate[];
};

export type Attribution = {
  tier: Tier;
  /** Two equally plausible candidates of the winning tier: left unresolved, counted as unnamed. */
  conflict: boolean;
  label: string | null;
  category: FixedPlaceCategory | "lodging" | "place" | null;
  fixedPlaceId: string | null;
  visitId: string | null;
  placeId: string | null;
  stayId: string | null;
  customer: string | null;
  purpose: "private" | "business" | "mixed" | null;
  purposeKey: string | null;
  purposeSource: "visit" | "stay" | "trip" | null;
  tripId: string | null;
  confidence: number;
};

const TIER_CONFIDENCE: Record<Tier, number> = {
  explicit: 1,
  visit: 0.9,
  lodging: 0.85,
  fixedPlace: 0.8,
  unnamed: 0.5,
};

const overlapMs = (a: Span, b: Span) =>
  Math.max(0, Math.min(a.untilMs, b.untilMs) - Math.max(a.fromMs, b.fromMs));

/** The nearest candidate, or a conflict when the runner-up is as near (within `CONFLICT_MARGIN_M`) and different. */
function nearest<T>(items: Array<{ item: T; d: number; key: string }>) {
  if (items.length === 0) return null;
  const sorted = [...items].sort((a, b) => a.d - b.d);
  // The runner-up is the nearest candidate with ANOTHER key: a second visit of one place hides nothing.
  const rival = sorted.find((x) => x.key !== sorted[0].key);
  const conflict = !!rival && rival.d - sorted[0].d < CONFLICT_MARGIN_M;
  return { item: sorted[0].item, d: sorted[0].d, conflict };
}

const accuracySlack = (s: DerivedSession, cap: number) => Math.min(s.medianAccuracyM ?? 0, cap);

function inValidity(p: FixedPlaceCandidate, session: DerivedSession): boolean {
  if (!p.validFrom && !p.validUntil) return true;
  const day = p.zone
    ? localDay(new Date(session.fromMs), p.zone)
    : new Date(session.fromMs).toISOString().slice(0, 10);
  if (p.validFrom && day < p.validFrom) return false;
  if (p.validUntil && day > p.validUntil) return false;
  return true;
}

type Winner = Omit<
  Attribution,
  "purpose" | "purposeKey" | "purposeSource" | "tripId" | "confidence"
> & {
  purposes: Array<{ purpose: string | null; purposeKey: string | null; source: "visit" | "stay" }>;
};

const empty = (tier: Tier): Winner => ({
  tier,
  conflict: false,
  label: null,
  category: null,
  fixedPlaceId: null,
  visitId: null,
  placeId: null,
  stayId: null,
  customer: null,
  purposes: [],
});

function winnerOf(session: DerivedSession, c: Candidates): Winner {
  const span = session.untilMs - session.fromMs;
  const correction = c.corrections.find((k) => overlapMs(k, session) * 2 > span);
  if (correction) return { ...empty("explicit"), label: correction.label };

  const visits = c.visits.flatMap((v) => {
    const inTime =
      v.atMs >= session.fromMs - VISIT_TIME_SLACK_MS &&
      v.atMs < session.untilMs + VISIT_TIME_SLACK_MS;
    const d = distanceM(session, v);
    return inTime && d <= VISIT_DISTANCE_M + accuracySlack(session, VISIT_DISTANCE_M)
      ? [{ item: v, d, key: v.placeId }]
      : [];
  });
  const stays = c.stays.flatMap((s) => {
    const d = distanceM(session, s);
    return overlapMs(s, session) > 0 && d <= s.radiusM + accuracySlack(session, s.radiusM)
      ? [{ item: s, d, key: `stay:${s.stayId}` }]
      : [];
  });
  const visit = nearest(visits);
  const stay = nearest(stays);
  // Visits and stays share one tier; the nearer one wins, an equally near different one conflicts.
  // One tier: a visit and a stay equally near are equally plausible, so neither wins.
  const crossTie = !!visit && !!stay && Math.abs(visit.d - stay.d) < CONFLICT_MARGIN_M;
  if (visit && (!stay || visit.d <= stay.d)) {
    const v = visit.item;
    const samePlace = visits.filter((x) => x.item.placeId === v.placeId).map((x) => x.item);
    return {
      ...empty("visit"),
      conflict: visit.conflict || crossTie,
      label: v.name,
      category: "place",
      visitId: v.id,
      placeId: v.placeId,
      purposes: samePlace.map((x) => ({
        purpose: x.purpose,
        purposeKey: x.purposeKey,
        source: "visit" as const,
      })),
    };
  }
  if (stay) {
    const s = stay.item;
    return {
      ...empty("lodging"),
      conflict: stay.conflict || crossTie,
      label: s.name,
      category: "lodging",
      stayId: s.stayId,
      purposes: [{ purpose: s.purpose, purposeKey: s.purposeKey, source: "stay" }],
    };
  }

  const midMs = session.fromMs + span / 2;
  const fixed = nearest(
    c.fixedPlaces.flatMap((p) => {
      const d = distanceM(session, p);
      const ok =
        d <= p.radiusM + accuracySlack(session, p.radiusM) &&
        inValidity(p, session) &&
        (!p.inWindow || p.inWindow(midMs));
      return ok ? [{ item: p, d, key: p.id }] : [];
    })
  );
  if (fixed) {
    const p = fixed.item;
    return {
      ...empty("fixedPlace"),
      conflict: fixed.conflict,
      label: p.name,
      category: p.category,
      fixedPlaceId: p.id,
      customer: p.category === "customer" ? p.name : null,
    };
  }
  return empty("unnamed");
}

/** Business and private by their trip's category; anything else says nothing. */
function tripPurpose(category: string | null): "private" | "business" | null {
  if (category === "business") return "business";
  if (category === "vacation" || category === "weekend" || category === "family") return "private";
  return null;
}

/**
 * Who a session belongs to, by precedence: explicit correction > matched
 * visit or stay > fixed-place geofence > unnamed. Purpose comes from the
 * winning entry, else its trip; presence at a place alone never sets one.
 */
export function attribute(session: DerivedSession, c: Candidates): Attribution {
  const w = winnerOf(session, c);
  const trip =
    c.trips
      .filter((t) => overlapMs(t, session) > 0)
      .sort((a, b) => overlapMs(b, session) - overlapMs(a, session))[0] ?? null;
  const known = w.purposes.filter((p) => p.purpose === "private" || p.purpose === "business");
  const kinds = new Set(known.map((p) => p.purpose));
  let purpose: Attribution["purpose"] = null;
  let purposeKey: string | null = null;
  let purposeSource: Attribution["purposeSource"] = null;
  if (kinds.size > 1) {
    purpose = "mixed";
    purposeSource = known[0].source;
  } else if (known.length) {
    purpose = known[0].purpose as "private" | "business";
    purposeKey = known.find((p) => p.purposeKey)?.purposeKey ?? null;
    purposeSource = known[0].source;
  } else if (trip && w.tier !== "unnamed" && w.category !== "home" && w.category !== "office") {
    // A trip's category is a default for what happens on it — never for home or office presence.
    purpose = tripPurpose(trip.category);
    purposeSource = purpose ? "trip" : null;
  }
  const accuracyFactor =
    session.medianAccuracyM === null
      ? 0.8
      : Math.max(0.5, 1 - session.medianAccuracyM / (2 * MAX_ACCURACY_M));
  const coverage = session.measuredMs / Math.max(1, session.untilMs - session.fromMs);
  const tier: Tier = w.conflict ? "unnamed" : w.tier;
  return {
    ...(w.conflict ? { ...empty("unnamed"), conflict: true } : w),
    tier,
    purpose: w.conflict ? null : purpose,
    purposeKey: w.conflict ? null : purposeKey,
    purposeSource: w.conflict ? null : purposeSource,
    tripId: trip?.id ?? null,
    confidence: Number((TIER_CONFIDENCE[tier] * accuracyFactor * (0.5 + coverage / 2)).toFixed(3)),
  } as Attribution;
}

// ---------------------------------------------------------------------------
// Days

/** `YYYY-MM-DD` plus `n` calendar days; pure date arithmetic, no zone. */
export function addDays(day: string, n: number): string {
  const ms = Date.parse(`${day}T00:00:00.000Z`) + n * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

/** The instant a local day starts in a zone (DST-safe: a 23 h or 25 h day stays exact). */
export function localDayStartMs(day: string, zone: string): number {
  return toInstant(`${day}T00:00`, zone, { origin: "machine" }).utc.getTime();
}

/** Measured milliseconds per local day of `zone`, with pieces split at local midnights. */
export function splitPiecesByDay(pieces: readonly Piece[], zone: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const [a, b] of pieces) {
    let from = a;
    while (from < b) {
      const day = localDay(new Date(from), zone);
      const next = localDayStartMs(addDays(day, 1), zone);
      const until = Math.min(b, next > from ? next : b);
      out.set(day, (out.get(day) ?? 0) + (until - from));
      from = until;
    }
  }
  return out;
}

/** The longest measured piece per local day of `zone`. */
export function longestPieceByDay(pieces: readonly Piece[], zone: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of pieces) {
    for (const [day, ms] of splitPiecesByDay([p], zone))
      out.set(day, Math.max(out.get(day) ?? 0, ms));
  }
  return out;
}

/** The local hour of an instant, for a window check; null for an unknown zone. */
export const localHour = (ms: number, zone: string) => wallClockParts(ms, zone)?.hour ?? null;

// ---------------------------------------------------------------------------
// Abstention

export type Coverage = { measuredDays: number; totalDays: number };
export type AbstainReason = "noData" | "thinCoverage" | "noPlace" | "privacyZone";

/** Whether a figure over these days may be shown; null = it may. */
export function abstainReason(coverage: Coverage): AbstainReason | null {
  if (coverage.measuredDays === 0 || coverage.totalDays === 0) return "noData";
  if (coverage.measuredDays / coverage.totalDays < MIN_COVERAGE_SHARE) return "thinCoverage";
  return null;
}

/** A day with enough measured time to count toward a figure's coverage. */
export const dayIsMeasured = (coveredMs: number) => coveredMs >= MIN_DAY_COVERED_MS;

/** The median of a list, or null for none (never 0). */
export const medianOf = median;

// ---------------------------------------------------------------------------
// Dimensions and day totals

/** A stored session as the day totals read it. */
export type CountedSession = {
  id: string;
  fromMs: number;
  untilMs: number;
  pieces: Piece[];
  zone: string;
  tier: Tier;
  category: string | null;
  fixedPlaceId: string | null;
  placeId: string | null;
  stayId: string | null;
  customer: string | null;
  purpose: string | null;
  purposeKey: string | null;
  tripId: string | null;
};

/**
 * The exclusive dimensions a session's time counts in. Each session lands in
 * exactly one key per dimension (place category, purpose), so a day's
 * `purpose:*` keys add up to its `all` — every instant allocated once.
 */
export function sessionKeys(s: CountedSession): string[] {
  const cat = s.category ?? (s.tier === "explicit" ? "named" : "unnamed");
  const keys = ["all", `tier:${s.tier}`, `cat:${cat}`];
  keys.push(`purpose:${s.purpose ?? "unknown"}`);
  if (s.purposeKey) keys.push(`purposeKey:${s.purposeKey}`);
  if (s.fixedPlaceId) keys.push(`fixed:${s.fixedPlaceId}`);
  if (s.placeId) keys.push(`place:${s.placeId}`);
  if (s.stayId) keys.push(`stay:${s.stayId}`);
  if (s.customer) keys.push(`customer:${s.customer}`);
  if (s.tripId) {
    keys.push(`trip:${s.tripId}`);
    if (s.purpose === "private") keys.push(`tripPrivate:${s.tripId}`);
  }
  return keys;
}

/** A home↔office leg longer than this is not a commute. */
export const COMMUTE_MAX_GAP_MS = 3 * 3_600_000;
/** A leg counts only when at least this share of it was measured. */
export const COMMUTE_MIN_MEASURED_SHARE = 0.5;

export type CommuteLeg = { fromMs: number; untilMs: number; fromId: string; toId: string };

/** Home→office and office→home legs between consecutive sessions, measured enough to count. */
export function commuteLegs(
  sessions: readonly CountedSession[],
  coverage: readonly Piece[]
): CommuteLeg[] {
  const sorted = [...sessions].sort((a, b) => a.fromMs - b.fromMs);
  const legs: CommuteLeg[] = [];
  for (let i = 1; i < sorted.length; i++) {
    const a = sorted[i - 1];
    const b = sorted[i];
    const pair = new Set([a.category, b.category]);
    if (
      !(pair.has("home") && pair.has("office")) ||
      a.tier !== "fixedPlace" ||
      b.tier !== "fixedPlace"
    )
      continue;
    const gap = b.fromMs - a.untilMs;
    if (gap <= 0 || gap > COMMUTE_MAX_GAP_MS) continue;
    const measured = sumPieces(clipPieces(coverage, a.untilMs, b.fromMs));
    if (measured / gap < COMMUTE_MIN_MEASURED_SHARE) continue;
    legs.push({ fromMs: a.untilMs, untilMs: b.fromMs, fromId: a.id, toId: b.id });
  }
  return legs;
}

export type DayTotals = {
  coveredMs: number;
  totals: Record<string, number>;
  sessionIds: Record<string, string[]>;
};

/**
 * The totals of the wanted local days: session time split in each session's
 * zone, the day's measured coverage and the commute legs in `profileZone`.
 * `max:cat:office` holds the day's longest uninterrupted office piece (a
 * maximum, not a sum).
 */
export function dayTotals(
  sessions: readonly CountedSession[],
  coverage: readonly Piece[],
  profileZone: string,
  wanted: ReadonlySet<string>
): Map<string, DayTotals> {
  const out = new Map<string, DayTotals>();
  const at = (day: string) => {
    let row = out.get(day);
    if (!row) {
      row = { coveredMs: 0, totals: {}, sessionIds: {} };
      out.set(day, row);
    }
    return row;
  };
  const addKey = (row: DayTotals, key: string, ms: number, id: string) => {
    row.totals[key] = (row.totals[key] ?? 0) + ms;
    const ids = (row.sessionIds[key] ??= []);
    if (!ids.includes(id)) ids.push(id);
  };
  for (const [day, ms] of splitPiecesByDay(coverage, profileZone)) {
    if (wanted.has(day)) at(day).coveredMs += ms;
  }
  for (const s of sessions) {
    const keys = sessionKeys(s);
    for (const [day, ms] of splitPiecesByDay(s.pieces, s.zone)) {
      if (!wanted.has(day) || ms <= 0) continue;
      const row = at(day);
      for (const k of keys) addKey(row, k, ms, s.id);
    }
    if (s.category === "office" && s.tier === "fixedPlace") {
      for (const [day, ms] of longestPieceByDay(s.pieces, s.zone)) {
        if (!wanted.has(day)) continue;
        const row = at(day);
        row.totals["max:cat:office"] = Math.max(row.totals["max:cat:office"] ?? 0, ms);
      }
    }
  }
  for (const leg of commuteLegs(sessions, coverage)) {
    const day = localDay(new Date(leg.fromMs), profileZone);
    if (wanted.has(day))
      addKey(at(day), "commute:homeOffice", leg.untilMs - leg.fromMs, `${leg.fromId}>${leg.toId}`);
  }
  return out;
}

/** A day counts as an office day when at least this much office time was measured on it. */
export const OFFICE_DAY_MIN_MS = 30 * 60_000;
