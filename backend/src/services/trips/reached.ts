import { dayBeginsIn } from "../../shared/statusDerivation";
import type { LocalDateValue, TimeValue } from "../../shared/time/wire";

/**
 * `reached` on the entries of a trip's timeline (spec 2026-12-06-app-follows-server, S1c):
 * "has this entry begun?" decided by the server, so the Companion draws a stop as done or
 * ahead without comparing a date. ADR 0004 §6 rule 5: an instant is compared with now as it
 * is; a day is compared through the instant that day begins in the entry's OWN zone — never the
 * traveller's current zone and never a client header (the same `dayBeginsIn` the status
 * derivation reads). Null where the entry has no start or only a month/year — not derivable,
 * never a guess that it is still ahead.
 */
export type StartValue = TimeValue | LocalDateValue | null | undefined;

const DAY = /^\d{4}-\d{2}-\d{2}/;

export function reachedAt(start: StartValue, nowMs: number): boolean | null {
  if (!start) return null;
  if ("utc" in start) {
    if (start.precision === "minute") {
      const t = Date.parse(start.utc);
      return Number.isFinite(t) ? t <= nowMs : null;
    }
    // A day-precision (or legacy `unknown`) instant is only good for its day on the wall.
    if (start.precision !== "day" && start.precision !== "unknown") return null;
    return dayReached(start.local.slice(0, 10), start.zone, nowMs);
  }
  return start.precision === "day" ? dayReached(start.date, start.zone, nowMs) : null;
}

function dayReached(date: string, zone: string | null, nowMs: number): boolean | null {
  if (!DAY.test(date)) return null;
  const anchor = new Date(`${date.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(anchor.getTime())) return null;
  return dayBeginsIn(anchor, zone).getTime() <= nowMs;
}

/** An entry carrying `times`, plus `reached` read from whichever start `pick` names. */
export function withReached<T extends { times?: unknown }>(
  entry: T,
  pick: (times: NonNullable<T["times"]>) => StartValue,
  nowMs: number
): T & { reached: boolean | null } {
  const times = entry.times as NonNullable<T["times"]> | undefined;
  return { ...entry, reached: times ? reachedAt(pick(times), nowMs) : null };
}
