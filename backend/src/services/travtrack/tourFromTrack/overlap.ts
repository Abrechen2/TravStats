import { intervalsOf } from "../spanHoles";
import type { DbTransaction } from "../../../db";
import { AppError } from "../../../middleware/errorHandler";
import { toDbDate } from "../../../shared/time/localDate";

/**
 * One recorded ride, one route (spec 2026-12-03-tour-from-track): a route
 * made with "Tour aus Track" holds its span to the minute, an older roadtrip
 * takeover by whole days. Both writers call this inside their transaction,
 * behind one lock per account, so two taps on "Anlegen" cannot both pass.
 *
 * `days` set: the minute span is checked against minute rows AND against
 * day-only takeovers on those days. `days` null (a roadtrip takeover, which
 * names days only): against minute rows alone — two day takeovers of the same
 * days stay allowed, as they were before minute spans existed.
 */
export async function refuseTrackOverlap(
  tx: DbTransaction,
  userId: string,
  span: {
    fromMs: number;
    untilMs: number;
    holes?: ReadonlyArray<{ fromMs: number; untilMs: number }>;
  },
  days: { first: string; last: string } | null
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`track-span:${userId}`}))`;
  // The union of the span's intervals, not its envelope: a repeated date's gap belongs to another date.
  const byMinute = intervalsOf(span).map((i) => ({
    trackFromAt: { lt: new Date(i.untilMs) },
    trackUntilAt: { gt: new Date(i.fromMs) },
  }));
  const clash = await tx.tripRoute.findFirst({
    where: {
      userId,
      OR: days
        ? [
            ...byMinute,
            {
              trackFromAt: null,
              trackFromDay: { lte: toDbDate(days.last) },
              trackToDay: { gte: toDbDate(days.first) },
            },
          ]
        : byMinute,
    },
    select: { id: true, kind: true },
  });
  if (clash) {
    throw new AppError(
      "A tour or roadtrip already holds this recorded span",
      409,
      "TOUR_FROM_TRACK_OVERLAP",
      undefined,
      { routeId: clash.id, kind: clash.kind }
    );
  }
}
