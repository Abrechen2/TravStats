/**
 * Late-added calendar events (owner, 2026-12-08): the calendar is read live and kept nowhere, and a
 * day is asked again only while it is dirty — so an appointment entered AFTER its day was marked
 * done never reached the open finding it belongs to (Santo, Holzkirchen: the stay finding stood
 * from 08.12., the event came later and was never matched). Before each run the last few days that
 * still hold an open finding without a place-matched event are read once; a day whose events
 * differ from what the last run saw has its visits bit reopened, so `enrichKnown` asks again.
 * Only a digest of the day's events is remembered, in memory (a restart asks once more).
 */
import crypto from "crypto";
import { prisma } from "../../../db";
import logger from "../../../utils/logger";
import { utcMidnight } from "../../countryDays/store";
import { profileZoneOf } from "../../../shared/time/profileZone";
import { utcDayOf, VISITS_BIT } from "../dirtyDays";
import { readCalendarDay, type CalendarMatchDeps, type DayEvent } from "./calendarMatch";

export const CALENDAR_RECHECK_DAYS = 3;
const DAY_MS = 86_400_000;
const DIGEST_MAX = 2000;
const digests = new Map<string, string>();
export const clearCalendarRecheckMemory = (): void => digests.clear();

const digestOf = (events: readonly DayEvent[]): string =>
  crypto
    .createHash("sha256")
    .update(
      events
        .map(({ event: e }) => [e.uid, e.startMs, e.endMs, e.title, e.location ?? ""].join("|"))
        .sort()
        .join("\n")
    )
    .digest("hex");

/** Never fails the run: a day not reopened now is reopened by the next run's look. */
export async function reopenDaysForLateEvents(
  userId: string,
  now: Date,
  deps: CalendarMatchDeps = {}
): Promise<number> {
  try {
    return await reopenChangedDays(userId, now, deps);
  } catch (error) {
    logger.warn({ operation: "travtrack.visits.calendarRecheckFailed", userId, error });
    return 0;
  }
}

/** Reopens the visits bit of recent days whose calendar changed; the number of days reopened. */
async function reopenChangedDays(
  userId: string,
  now: Date,
  deps: CalendarMatchDeps = {}
): Promise<number> {
  if (!(await prisma.calendarSource.count({ where: { userId, enabled: true } }))) return 0;
  const rows = await prisma.dawarichStay.findMany({
    where: {
      userId,
      provider: "travtrack",
      status: "pending",
      sourceStartAt: { gte: new Date(now.getTime() - CALENDAR_RECHECK_DAYS * DAY_MS) },
    },
    select: { sourceStartAt: true, evidence: true },
    take: 200,
  });
  const days = [
    ...new Set(
      rows
        .filter((r) => {
          const cal = (r.evidence as { calendar?: { match?: string } } | null)?.calendar;
          return !cal || cal.match === "context";
        })
        .map((r) => utcDayOf(r.sourceStartAt.getTime()))
    ),
  ].sort();
  if (days.length === 0) return 0;
  const window = {
    fromMs: utcMidnight(days[0]).getTime() - DAY_MS / 2,
    untilMs: utcMidnight(days[days.length - 1]).getTime() + DAY_MS * 1.5,
  };
  const read = deps.read
    ? await deps.read(userId, window)
    : await readCalendarDay(userId, window, (await profileZoneOf(userId)).zone, deps.readDeps);
  // A source that did not answer says nothing about what changed.
  if (read.failed > 0) return 0;
  const digestOfDay = (day: string): string => {
    const from = utcMidnight(day).getTime() - DAY_MS / 2;
    // By overlap, not start: a multi-day event that began earlier still covers the day.
    return digestOf(
      read.events.filter((c) => c.event.endMs > from && c.event.startMs < from + DAY_MS * 2)
    );
  };
  const changed = days.filter((day) => digests.get(`${userId}|${day}`) !== digestOfDay(day));
  if (changed.length === 0) return 0;
  await prisma.$executeRaw`
    UPDATE travtrack_dirty_days SET done = done & ~${VISITS_BIT}::int, version = version + 1
     WHERE user_id = ${userId} AND day = ANY(${changed}::date[])`;
  // Remembered only once the day is reopened: a failed update is looked at again next run.
  if (digests.size + changed.length > DIGEST_MAX) digests.clear();
  for (const day of changed) digests.set(`${userId}|${day}`, digestOfDay(day));
  return changed.length;
}
