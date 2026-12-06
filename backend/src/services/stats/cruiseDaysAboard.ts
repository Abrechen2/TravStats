/**
 * `daysAboard` on `GET /stats/cruise?year=`: the cruise days that fall INTO the year.
 *
 * Deliberately not read off the tab's own rows. Those are the cruises that STARTED in the year
 * (`startedIn`, the overview's rule: an event counts once, in the year it began), so a cruise
 * from 30 Dec to 2 Jan would give its four days to the old year and the new year none. A figure
 * named "days aboard in 2025" has to count the days of 2025, so this reads every sailed cruise
 * that touches the year and clips each to it (`shared/cruiseDays.ts`).
 *
 * Null when no sailed cruise has a known span touching the year; never 0.
 */
import { prisma } from "../../db";
import { countableCruiseWhere } from "../../shared/cruiseCounting";
import { cruiseDaysWithinYear } from "../../shared/cruiseDays";
import { fromDbDate } from "../../shared/time/localDate";
import { dbDayOrNull } from "../timeModel/dayColumns";

const DAY_MS = 86_400_000;

/** The cruise's local day: the day column, else the day its legacy anchor holds. */
export function cruiseLocalDay(day: Date | null, legacy: Date | null): string | null {
  const column = day ?? dbDayOrNull(legacy);
  return column === null ? null : fromDbDate(column);
}

export async function loadCruiseDaysAboard(userId: string, year: number): Promise<number | null> {
  const from = new Date(Date.UTC(year, 0, 1) - DAY_MS);
  const to = new Date(Date.UTC(year + 1, 0, 1) + DAY_MS);
  // One day of margin each side: the legacy anchors are wall clocks, the exact cut is the day strings.
  const cruises = await prisma.cruise.findMany({
    where: {
      userId,
      ...countableCruiseWhere(),
      // Each end falls back to its legacy anchor on its own: a row with a day column at one end
      // and only the old date at the other is still a span.
      AND: [
        { OR: [{ startDay: { lt: to } }, { startDay: null, startDate: { lt: to } }] },
        { OR: [{ endDay: { gte: from } }, { endDay: null, endDate: { gte: from } }] },
      ],
    },
    select: { startDay: true, endDay: true, startDate: true, endDate: true },
  });
  let total: number | null = null;
  for (const cruise of cruises) {
    const days = cruiseDaysWithinYear(
      cruiseLocalDay(cruise.startDay, cruise.startDate),
      cruiseLocalDay(cruise.endDay, cruise.endDate),
      year
    );
    if (days !== null && days > 0) total = (total ?? 0) + days;
  }
  return total;
}
