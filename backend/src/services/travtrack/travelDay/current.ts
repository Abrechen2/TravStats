import { now as clockNow } from "../../../shared/time/clock";
import {
  isKnownZone,
  localDateOf,
  ruleAt,
  zoneAt,
  type ZoneSource,
} from "../../../shared/time/travelDay";
import { dayRulesOf, homeSpansFor, loadTimeline } from "./timeline";
import { travelDayOf } from "./read";

/** Where the person is right now, and the date it is there (ADR 0004, `GET /time/current-zone`). */
export interface CurrentZone {
  zone: string;
  source: ZoneSource;
  /** When the zone began, when this server can tell (a change inside today's windows); else null. */
  since: string | null;
  /** The calendar date on that zone's wall. */
  today: string;
  /** The home zone in force now. */
  homeZone: string;
}

/**
 * The current zone of an account. `clientZone` (`X-Client-Zone`, the device's zone now) stands in
 * for source 1 in THIS answer's display fields only: it is never stored and never a status input.
 */
export async function currentZoneOf(
  userId: string,
  options: { at?: Date; clientZone?: string | null } = {}
): Promise<CurrentZone> {
  const at = options.at ?? clockNow();
  const atMs = at.getTime();
  const rules = await dayRulesOf(userId);
  const homes = await homeSpansFor(userId);
  const homeZone =
    [...homes].reverse().find((h) => !h.fromAt || Date.parse(h.fromAt) <= atMs)?.zone ??
    homes[0]?.zone ??
    "UTC";
  if (options.clientZone && isKnownZone(options.clientZone)) {
    return {
      zone: options.clientZone,
      source: "device",
      since: null,
      today: localDateOf(atMs, options.clientZone),
      homeZone,
    };
  }
  if (ruleAt(rules, atMs) === "legacy") {
    // Before the account's cutover the day is still the home zone's.
    return {
      zone: homeZone,
      source: "home",
      since: null,
      today: localDateOf(atMs, homeZone),
      homeZone,
    };
  }
  const timeline = await loadTimeline(userId, atMs - 1, atMs + 1, rules);
  const answer = zoneAt(timeline, atMs);
  const today = localDateOf(atMs, answer.zone);
  const read = await travelDayOf(userId, today);
  const change = [...read.zoneChanges]
    .reverse()
    .find((c) => c.to === answer.zone && Date.parse(c.at) <= atMs);
  return { zone: answer.zone, source: answer.source, since: change?.at ?? null, today, homeZone };
}
