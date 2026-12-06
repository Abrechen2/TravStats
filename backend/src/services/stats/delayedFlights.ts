import { prisma } from "../../db";
import type { Prisma } from "../../prisma";
import { countableFlightWhere } from "../../shared/flightCounting";
import { ON_TIME_GRACE_MINUTES } from "../punctualityStats";

/**
 * Delayed flights of the account: countable flights whose recorded delay is NOT on time —
 * `delayMinutes >= ON_TIME_GRACE_MINUTES` (15; "strictly under 15 is on time", the rule of
 * `/stats/punctuality`, AUD-081). `scope` is `buildWhere`'s year/user where. Null when no counted
 * flight carries a delay figure: no data is not "0 delayed".
 */
export async function loadDelayedFlightCount(
  scope: Prisma.FlightWhereInput
): Promise<number | null> {
  const sampled = { ...scope, ...countableFlightWhere(), delayMinutes: { not: null } };
  const [sample, delayed] = await Promise.all([
    prisma.flight.count({ where: sampled }),
    prisma.flight.count({
      where: { ...sampled, delayMinutes: { gte: ON_TIME_GRACE_MINUTES } },
    }),
  ]);
  return sample === 0 ? null : delayed;
}
