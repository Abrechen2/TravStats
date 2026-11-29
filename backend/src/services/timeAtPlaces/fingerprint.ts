import { createHash } from "node:crypto";

import { prisma } from "../../db";
import { TIME_AT_PLACES_RULE_VERSION } from "../../shared/timeAtPlaces";

/**
 * The inputs of an account's time at places that are not points (spec
 * 2026-11-29): fixed places, the home and lodging circles, visits, stays,
 * lodgings, trips, named stops and the home periods. Counts and the newest
 * `updated_at` of each, so an edit and a delete both change it. The nightly
 * job rebuilds every day of the account when it changes — the edit paths of
 * those tables need no hook of their own.
 */
export async function inputFingerprint(userId: string): Promise<string> {
  const [row] = await prisma.$queryRaw<Array<Record<string, string | null>>>`
    SELECT
      (SELECT count(*)::text || ':' || coalesce(max(updated_at)::text, '') FROM travtrack_fixed_places WHERE user_id = ${userId}) AS fixed,
      (SELECT coalesce(max(updated_at)::text, '') FROM travtrack_place_settings WHERE user_id = ${userId}) AS settings,
      (SELECT count(*)::text || ':' || coalesce(max(updated_at)::text, '') FROM place_visits WHERE user_id = ${userId}) AS visits,
      (SELECT count(*)::text || ':' || coalesce(max(updated_at)::text, '') FROM places WHERE user_id = ${userId}) AS places,
      (SELECT count(*)::text || ':' || coalesce(max(updated_at)::text, '') FROM lodging_stays WHERE user_id = ${userId}) AS stays,
      (SELECT count(*)::text || ':' || coalesce(max(updated_at)::text, '') FROM lodgings WHERE user_id = ${userId}) AS lodgings,
      (SELECT count(*)::text || ':' || coalesce(max(updated_at)::text, '') FROM trips WHERE user_id = ${userId}) AS trips,
      (SELECT count(*)::text || ':' || coalesce(max(updated_at)::text, '') FROM travtrack_stop_places WHERE user_id = ${userId}) AS named`;
  const settings = await prisma.userSettings.findUnique({
    where: { userId },
    select: { data: true, homePlace: true },
  });
  const data = (settings?.data ?? {}) as Record<string, unknown>;
  const home = JSON.stringify([data.homePeriods ?? null, settings?.homePlace ?? null]);
  return createHash("sha256")
    .update(JSON.stringify([TIME_AT_PLACES_RULE_VERSION, row, home]))
    .digest("hex")
    .slice(0, 32);
}
