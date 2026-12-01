import { prisma } from "../../../db";
import { loadHomePeriods } from "../../home/homeStore";
import { periodAt, type HomePeriod } from "../../../utils/homeAirport";
import { localDay } from "../../../shared/time/instant";
import { meters, RADIUS_METERS } from "./detect";

/**
 * Daily places are not findings.
 *
 * Every scan re-suggested home, the office and the gym, because the only
 * memory was "a row overlapping this interval": a new day is a new interval.
 * Two rules end that without guessing:
 *
 *  - a stay at the user's CONFIRMED residence for that day is never suggested.
 *    An unconfirmed residence is the old home airport's position, and a stay
 *    at an airport is a legitimate question.
 *  - a location the user has rejected on `REJECTIONS_TO_SILENCE` different
 *    days within `RADIUS_METERS` is not suggested again. One rejection is an
 *    answer about one visit; two visits rejected are an answer about the place.
 *    Two findings of ONE day are one visit: a stop cut in two by a gap in the
 *    recording gave two nameless findings on 13.11.2026, both rejected in one
 *    sweep, and that silenced a customer's hotel for good — the appointment
 *    there on 30.11. got no lookup, no plugin answer and no suggestion.
 */
export const HOME_RADIUS_M = 300;
export const REJECTIONS_TO_SILENCE = 2;
/** Newest rejections considered — bounds the read on an account that has answered for years. */
const REJECTION_MEMORY_CAP = 5000;

export interface SuppressionContext {
  periods: readonly HomePeriod[];
  /** `day`: the rejected finding's own local day; rejections of one day count once. */
  rejected: readonly { lat: number; lon: number; day: string }[];
}

export async function loadSuppression(userId: string): Promise<SuppressionContext> {
  const [periods, rows] = await Promise.all([
    loadHomePeriods(userId),
    prisma.dawarichStay.findMany({
      where: { userId, status: "rejected" },
      select: { sourceLat: true, sourceLon: true, sourceStartAt: true, zone: true, evidence: true },
      orderBy: [{ resolvedAt: { sort: "desc", nulls: "last" } }, { id: "asc" }],
      take: REJECTION_MEMORY_CAP,
    }),
  ]);
  // A rejected market/venue finding answers for that venue, which has its own
  // identity memory; it says nothing about a plain stop nearby.
  const rejected = rows
    .filter((r) => !(r.evidence as { market?: unknown } | null)?.market)
    .map((r) => ({
      lat: r.sourceLat,
      lon: r.sourceLon,
      day: localDay(r.sourceStartAt, r.zone),
    }));
  return { periods, rejected };
}

export function suppressionReason(
  candidate: { lat: number; lon: number },
  day: string,
  context: SuppressionContext
): "home" | "rejected" | null {
  const period = periodAt(context.periods, day);
  if (
    period?.residenceConfirmed &&
    period.residence &&
    meters(period.residence, candidate) <= HOME_RADIUS_M
  )
    return "home";
  const days = new Set(
    context.rejected.filter((r) => meters(r, candidate) <= RADIUS_METERS).map((r) => r.day)
  );
  return days.size >= REJECTIONS_TO_SILENCE ? "rejected" : null;
}
