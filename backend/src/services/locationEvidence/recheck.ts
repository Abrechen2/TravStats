/**
 * Does a TravTrack finding's evidence still hold? (TravTrack plan E4, step 2.)
 * Asked on accept, against the history as it is NOW, by the kind's own
 * detector rules over the finding's window ± 30 minutes:
 *
 *   - stay: `detectStays` (its accuracy, speed, gap, point and duration rules)
 *     still finds a stop within `2 × RADIUS_METERS` of the finding's position
 *     that covers at least 80 % of its window;
 *   - market / venue: `detectMarketVisits` against the finding's own areas,
 *     read from the public catalogue cache only (no map request is made on
 *     accept), still finds a visit to one of them — which also means the
 *     venue's minimum duration and gap rules. When the cache no longer holds
 *     the area, the finding is `unverifiable`: never accepted on a weaker rule
 *     than the detector's, never invalidated without proof.
 *
 * The history generation the read captured comes back with the outcome, so
 * the publication can tell a removal that landed after this read (E5's fence).
 * Entries made by accepting are not points and are never read here: an
 * acceptance cannot support itself.
 */
import type { CatalogStore } from "../dawarich/marketVisits/catalog";
import { discoverMarketAreas } from "../dawarich/marketVisits/catalog";
import { marketCatalogStore } from "../dawarich/marketVisits/catalogStore";
import { detectMarketVisits } from "../dawarich/marketVisits/detect";
import type { VenueType } from "../dawarich/marketVisits/venueTypes";
import { detectStays, meters, RADIUS_METERS, type StayPoint } from "../dawarich/stays/detect";
import { deriveDay } from "../travtrack/dayDerivation";
import { gapLeavesArea } from "../travtrack/visits/eventMerge";
import { readTravTrackDerivation } from "./derivationRead";
import { toDetectorInput } from "./toDetectorInput";

const SLACK_MS = 30 * 60_000;
/** Share of the finding's window a re-found stop must cover. */
const MIN_COVER = 0.8;

export type RecheckRow = {
  sourceStartAt: Date;
  sourceEndAt: Date;
  sourceLat: number;
  sourceLon: number;
  evidence: unknown;
};

/**
 * `unverifiable`: the rules cannot be run right now (a venue's map area is no
 * longer in the catalogue cache). Neither accepted nor invalidated — the
 * finding stays open until its evidence can be checked again.
 */
export type Recheck = { outcome: "holds" | "invalidated" | "unverifiable"; generation: bigint };

type FindingEvidence = {
  kind?: string;
  /** A finding read from a derived stop (`travtrack/visits`), not from the stay detector. */
  visit?: unknown;
  market?: { areaIds?: string[]; venueType?: VenueType };
};

function stayHolds(points: readonly StayPoint[], row: RecheckRow, truncated: boolean): boolean {
  const from = row.sourceStartAt.getTime();
  const until = row.sourceEndAt.getTime();
  const span = Math.max(1, until - from);
  const source = { lat: row.sourceLat, lon: row.sourceLon };
  return detectStays(points, truncated).some((c) => {
    if (meters(c, source) > RADIUS_METERS * 2) return false;
    const overlap = Math.min(until, c.endAt.getTime()) - Math.max(from, c.startAt.getTime());
    return overlap / span >= MIN_COVER;
  });
}

/** The catalogue cache, read-only: a lookup on accept never spends the map budget. */
const cacheOnly = (store: CatalogStore): CatalogStore => ({
  read: (key) => store.read(key),
  write: async () => {},
  claim: async () => null,
  complete: async () => {},
});

/**
 * Five still fixes at the finding's own position, used ONLY to choose which
 * cached map tiles to read: the tile planner wants an observed dwell, and
 * after a deletion too few real points may be left to name the finding's tile
 * — which is exactly when the detector must still run and say no.
 */
function tileProbe(row: RecheckRow): StayPoint[] {
  return Array.from({ length: 5 }, (_, i) => ({
    id: `probe-${i}`,
    latitude: row.sourceLat,
    longitude: row.sourceLon,
    timestampMs: row.sourceStartAt.getTime() + i * 2 * 60_000,
    altitude: null,
    accuracy: null,
    velocity: null,
    trackId: null,
  }));
}

/**
 * A stop finding holds while the day's own stop derivation still finds a stop
 * where it was, covering at least `MIN_COVER` of its window. The detector's
 * 20-minute rule does not apply: the stop's rule is the shorter `STOP_MS`.
 */
async function visitHolds(userId: string, row: RecheckRow): Promise<boolean> {
  const from = row.sourceStartAt.getTime();
  const until = row.sourceEndAt.getTime();
  const evidence = row.evidence;
  const derived = await deriveDay(userId, { fromMs: from - SLACK_MS, untilMs: until + SLACK_MS });
  // A finding merged by one calendar event (`travtrack/visits/eventMerge.ts`) holds when each of
  // its parts does: the silence between them is assumed time that no stop covers, so the whole
  // window can never reach MIN_COVER.
  const parts = mergedParts(evidence);
  if (parts.length > 0) {
    // ...and the silence between them still holds nothing that leaves the place.
    const here = { lat: row.sourceLat, lon: row.sourceLon };
    const read = { segments: derived.read.segments, removedAtMs: derived.raw.removedAtMs };
    const sorted = [...parts].sort((a, b) => a.fromMs - b.fromMs);
    const gapsClear = sorted.every(
      (p, i) => i === 0 || !gapLeavesArea(read, here, sorted[i - 1].untilMs, p.fromMs)
    );
    return gapsClear && parts.every((part) => stopCovers(derived.whole, row, part));
  }
  return stopCovers(derived.whole, row, { fromMs: from, untilMs: until });
}

type Window = { fromMs: number; untilMs: number };

/** The windows of the findings a merged one stands for; empty for any other finding. */
function mergedParts(evidence: unknown): Window[] {
  const parts = (evidence as { visit?: { parts?: unknown } } | null)?.visit?.parts;
  if (!Array.isArray(parts)) return [];
  return parts.flatMap((p: { startAt?: unknown; endAt?: unknown }) => {
    const [fromMs, untilMs] = [Date.parse(String(p?.startAt)), Date.parse(String(p?.endAt))];
    return Number.isFinite(fromMs) && Number.isFinite(untilMs) ? [{ fromMs, untilMs }] : [];
  });
}

function stopCovers(
  whole: readonly { anchor: { lat: number; lon: number }; fromMs: number; untilMs: number }[],
  row: RecheckRow,
  w: Window
): boolean {
  const span = Math.max(1, w.untilMs - w.fromMs);
  return whole.some((s) => {
    if (meters(s.anchor, { lat: row.sourceLat, lon: row.sourceLon }) > RADIUS_METERS * 2)
      return false;
    return (Math.min(w.untilMs, s.untilMs) - Math.max(w.fromMs, s.fromMs)) / span >= MIN_COVER;
  });
}

async function venueOutcome(
  points: readonly StayPoint[],
  row: RecheckRow,
  evidence: FindingEvidence,
  store: CatalogStore
): Promise<Recheck["outcome"]> {
  const areaIds = new Set(evidence.market?.areaIds ?? []);
  const tilePoints = [...points, ...tileProbe(row)];
  const found = new Map<string, Awaited<ReturnType<typeof discoverMarketAreas>>["areas"][number]>();
  // The scan cached its tiles as market or venue tiles, by its consent then.
  for (const includeVenues of [false, true]) {
    const catalog = await discoverMarketAreas(tilePoints, {
      store: cacheOnly(store),
      isAllowed: async () => true,
      includeVenues,
    });
    for (const area of catalog.areas) if (areaIds.has(area.id)) found.set(area.id, area);
  }
  if (!found.size) return "unverifiable";
  return detectMarketVisits(points, [...found.values()]).some(
    (v) => areaIds.has(v.marketId) || v.areaIds.some((id) => areaIds.has(id))
  )
    ? "holds"
    : "invalidated";
}

export async function recheckFinding(
  userId: string,
  row: RecheckRow,
  options: { store?: CatalogStore } = {}
): Promise<Recheck> {
  const read = await readTravTrackDerivation(userId, {
    fromMs: row.sourceStartAt.getTime() - SLACK_MS,
    untilMs: row.sourceEndAt.getTime() + SLACK_MS + 1,
  });
  const points = read.points.filter((p) => !p.inFlight).map(toDetectorInput);
  const evidence = (row.evidence ?? {}) as FindingEvidence;
  const outcome =
    evidence.kind === "market" || evidence.kind === "venue"
      ? await venueOutcome(points, row, evidence, options.store ?? marketCatalogStore)
      : evidence.visit
        ? (await visitHolds(userId, row))
          ? "holds"
          : "invalidated"
        : stayHolds(points, row, read.coverage === "truncated")
          ? "holds"
          : "invalidated";
  return { outcome, generation: read.generation };
}
