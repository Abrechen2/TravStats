import { prisma } from "../../db";
import type { DbTransaction } from "../../db";
import { TIME_AT_PLACES_BIT } from "../travtrack/dirtyDays";
import { scheduleTimeAtPlacesRun } from "./backgroundRuns";

/**
 * Time at places (spec 2026-11-29): an input that is not a point changed — a
 * fixed place, the home circle, the lodging switch — so every day of the
 * account is rebuilt by the next run. Point uploads, deletions and source
 * changes clear the bit on their own days already (`dirtyDays.ts`).
 */
export async function invalidateTimeAtPlaces(
  userId: string,
  db: Pick<DbTransaction, "$executeRaw"> = prisma
): Promise<void> {
  await db.$executeRaw`
    UPDATE travtrack_dirty_days SET done = done & ~${TIME_AT_PLACES_BIT}::int
     WHERE user_id = ${userId} AND (done & ${TIME_AT_PLACES_BIT}) <> 0`;
  // The debounce outlasts the caller's transaction; the rebuild starts minutes later, not tonight.
  scheduleTimeAtPlacesRun(userId);
}

/**
 * Every UTC day holding a point of the account gets a dirty-day row with the
 * time-at-places bit cleared; a missing row is created as `markTravTrackDaysDirty`
 * would. For the first run of an account and a rule-version bump.
 */
export async function markAllDaysForTimeAtPlaces(userId: string): Promise<number> {
  return prisma.$executeRaw`
    WITH RECURSIVE days(day) AS (
      SELECT (SELECT min(t)::date FROM travtrack_points WHERE user_id = ${userId})
      UNION ALL
      SELECT (SELECT p.t::date FROM travtrack_points p
               WHERE p.user_id = ${userId} AND p.t >= (days.day + 1)::timestamp
               ORDER BY p.t LIMIT 1)
        FROM days WHERE days.day IS NOT NULL
    )
    INSERT INTO travtrack_dirty_days (user_id, day, version, done)
    SELECT ${userId}, day, 1, 0 FROM days WHERE day IS NOT NULL
    ON CONFLICT (user_id, day)
    DO UPDATE SET done = travtrack_dirty_days.done & ~${TIME_AT_PLACES_BIT}::int`;
}
