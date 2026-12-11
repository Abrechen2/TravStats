import { prisma } from "../../../db";
import { meters, RADIUS_METERS } from "../../dawarich/stays/detect";

/**
 * "Wahrscheinlich Laden": a short stop at a place where the owner has confirmed charging before
 * (owner decision 2026-12-09). Evidence day: a 21-minute stop at a public fast charger was offered
 * only the plugin customer 117 m away, because nothing knew the owner always charges there.
 *
 * Two sources, neither sends anything off the server: the owner's OWN confirmations (a visit he
 * accepted with `stopKind = "charging"`), and, for a stop never confirmed before, a mapped charger
 * or motorway rest area at a short stop (owner decision 2026-12-11). Both only preselect.
 */

export const CHARGING = "charging";
/** The car needs at most this long at a charger; a longer stop is something else. */
export const CHARGING_MAX_MS = 40 * 60_000;
const BOX_DEG = 0.004; // ~440 m, generous; the distance check is exact

export interface LearnedKind {
  kind: typeof CHARGING;
  /** Confirmed charging visits at the place. */
  count: number;
  /** Rises with the count; one confirmation 0.7, three 0.9, never above 0.95. */
  confidence: number;
  place: { id: string; name: string; lat: number; lon: number };
  distanceM: number;
}

export const learnedConfidence = (count: number): number => Math.min(0.95, 1 - 0.3 / count);

/** The charging place the stop sits at, or null: too long, or no confirmed charger within the stay radius. */
export async function learnChargingKind(
  userId: string,
  stop: { fromMs: number; untilMs: number; lat: number; lon: number }
): Promise<LearnedKind | null> {
  if (stop.untilMs - stop.fromMs > CHARGING_MAX_MS) return null;
  const visits = await prisma.placeVisit.findMany({
    where: {
      userId,
      stopKind: CHARGING,
      place: {
        userId,
        lat: { gte: stop.lat - BOX_DEG, lte: stop.lat + BOX_DEG },
        lon: { gte: stop.lon - BOX_DEG * 2, lte: stop.lon + BOX_DEG * 2 },
      },
    },
    select: { place: { select: { id: true, name: true, lat: true, lon: true } } },
  });
  const byPlace = new Map<string, LearnedKind>();
  for (const { place } of visits) {
    const distanceM = meters(place, stop);
    if (distanceM > RADIUS_METERS) continue;
    const seen = byPlace.get(place.id);
    const count = (seen?.count ?? 0) + 1;
    byPlace.set(place.id, {
      kind: CHARGING,
      count,
      confidence: learnedConfidence(count),
      place,
      distanceM: Math.round(distanceM),
    });
  }
  return (
    [...byPlace.values()].sort((a, b) => b.count - a.count || a.distanceM - b.distanceM)[0] ?? null
  );
}

const CHARGER_RADIUS_M = 100;
const REST_AREA_TYPES = new Set(["services", "rest_area"]);

interface Nearby {
  name?: string;
  type?: string;
  distanceM?: number;
}

/** The charger (or motorway rest area) a short stop stands at, read from its stored evidence. */
export function chargerNearby(evidence: unknown): { name: string } | null {
  const visit = (
    evidence as {
      visit?: {
        durationMs?: number;
        distanceM?: number;
        venue?: Nearby | null;
        alternatives?: Nearby[];
      };
    } | null
  )?.visit;
  if (visit?.durationMs === undefined || visit.durationMs > CHARGING_MAX_MS) return null;
  const chargers = [
    ...(visit.venue ? [{ ...visit.venue, distanceM: visit.distanceM }] : []),
    ...(visit.alternatives ?? []),
  ]
    .filter((v) => v.type === "charging_station" && (v.distanceM ?? Infinity) <= CHARGER_RADIUS_M)
    .sort((a, b) => (a.distanceM ?? 0) - (b.distanceM ?? 0));
  const restArea = REST_AREA_TYPES.has(visit.venue?.type ?? "") ? visit.venue : undefined;
  const name = chargers[0]?.name ?? restArea?.name;
  return name ? { name } : null;
}
