import { now as clockNow } from "../../shared/time/clock";
import { dayAnchorNowFor } from "../../shared/time/profileZone";
import { isValidZone } from "../../shared/time/zonedParts";
import type { DbTransaction } from "../../db";

/**
 * What a stay's stored status is derived against (ADR 0004 §6, rule 5): a stay that names its own
 * zone is read on ITS calendar — the real instant against the instant its day begins there; a
 * stay without one on the profile calendar, as a day anchor against the profile wall clock (the
 * rule before 0004). Never the traveller's current zone, never a client header.
 */
export async function stayStatusClock(
  userId: string,
  stayZone: string | null | undefined,
  db?: Pick<DbTransaction, "userSettings">
): Promise<{ now: Date; zone: string | null }> {
  if (stayZone && isValidZone(stayZone)) return { now: clockNow(), zone: stayZone };
  return { now: await dayAnchorNowFor(userId, db), zone: null };
}
