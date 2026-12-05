import { prisma, type DbTransaction } from "../../db";
import { now } from "../../shared/time/clock";
import type { HomeSpan } from "../../shared/time/travelDay";
import { markPointDaysDirtyFrom } from "../travtrack/dirtyDays";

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
 * Records the zone a profile now names, inside the caller's transaction. A
 * per-account advisory lock serialises concurrent first writes, so two
 * requests cannot both write the since-ever span.
 *
 * No span yet (a new account): it holds since ever, there is no earlier zone to
 * protect. The zone already in force: nothing. Otherwise a span starting now.
 */
export async function recordHomeZoneIn(
  tx: DbTransaction,
  userId: string,
  zone: string,
  at: Date = now()
): Promise<{ recorded: boolean }> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`home_zone:${userId}`}))`;
  const latest = await tx.homeZoneSpan.findFirst({
    where: { userId, fromAt: { lte: at } },
    orderBy: { fromAt: "desc" },
    select: { zone: true },
  });
  if (latest?.zone === zone) return { recorded: false };
  const fromAt = latest ? at : HOME_ZONE_SINCE_EVER;
  await tx.homeZoneSpan.upsert({
    where: { userId_fromAt: { userId, fromAt } },
    create: { userId, fromAt, zone },
    update: { zone },
  });
  // A new home zone re-cuts the days from `fromAt` on, never the days before it; a first span
  // (a new account) changes no answer, the profile zone already stood in for it.
  if (latest) await markPointDaysDirtyFrom(tx, userId, fromAt.getTime());
  return { recorded: true };
}

/** `recordHomeZoneIn` in a transaction of its own. */
export function recordHomeZone(
  userId: string,
  zone: string,
  at: Date = now()
): Promise<{ recorded: boolean }> {
  return prisma.$transaction((tx) => recordHomeZoneIn(tx, userId, zone, at));
}
