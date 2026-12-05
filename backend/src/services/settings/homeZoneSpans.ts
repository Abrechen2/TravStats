import { prisma, type DbTransaction } from "../../db";
import { now } from "../../shared/time/clock";
import type { HomeSpan } from "../../shared/time/travelDay";

/**
 * The dated history of an account's home zone (ADR 0004): the zone that
 * answers "where is the person" when no point, flight or entry does. A profile
 * change appends a span from now on and never re-cuts the past — before the
 * `home_zone_spans` table a changed profile zone moved every old day with it.
 *
 * `fromAt` at the epoch is "since ever": a primary key cannot hold NULL, and a
 * JS `Date` cannot hold `-infinity`, so the epoch stands for it and the pure
 * functions in `shared/time/travelDay.ts` read it back as `null`.
 */

export const HOME_ZONE_SINCE_EVER = new Date(0);

type Db = Pick<DbTransaction, "homeZoneSpan">;

/** The spans as the pure day functions take them. */
export async function homeSpansOf(userId: string, db: Db = prisma): Promise<HomeSpan[]> {
  const rows = await db.homeZoneSpan.findMany({
    where: { userId },
    orderBy: { fromAt: "asc" },
    select: { fromAt: true, zone: true },
  });
  return rows.map((r) => ({
    fromAt: r.fromAt.getTime() <= HOME_ZONE_SINCE_EVER.getTime() ? null : r.fromAt.toISOString(),
    zone: r.zone,
  }));
}

/**
 * Records the zone a profile now names. No span yet (a new account): it holds
 * since ever, there is no earlier zone to protect. The zone already in force:
 * nothing. Otherwise a span starting now.
 */
export async function recordHomeZone(
  userId: string,
  zone: string,
  db: Db = prisma,
  at: Date = now()
): Promise<{ recorded: boolean }> {
  const latest = await db.homeZoneSpan.findFirst({
    where: { userId, fromAt: { lte: at } },
    orderBy: { fromAt: "desc" },
    select: { zone: true },
  });
  if (latest?.zone === zone) return { recorded: false };
  const fromAt = latest ? at : HOME_ZONE_SINCE_EVER;
  await db.homeZoneSpan.upsert({
    where: { userId_fromAt: { userId, fromAt } },
    create: { userId, fromAt, zone },
    update: { zone },
  });
  return { recorded: true };
}
