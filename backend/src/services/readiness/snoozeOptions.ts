import { now as clockNow } from "../../shared/time/clock";
import { shiftDate, startOfDayMs } from "../../shared/time/travelDay";
import { serializeTime, type TimeValue } from "../../shared/time/wire";
import { todayFor } from "../entryDay/entryDay";
import { SNOOZE_MAX_MS } from "./state";

/**
 * The snooze choices the readiness page offers, with their end decided here (spec
 * 2026-12-06-app-follows-server, S1c): the app computes no `until`.
 *
 * Rule: `Nd` ends at the END of the traveller's local day N days from today — the instant that
 * day's successor begins in the traveller's zone (ADR 0004; `X-Client-Zone` else the account's
 * current zone) — so "1d" taken at 23:59 does not lapse a minute later. The 30-day cap of
 * `POST .../snooze` stays: an end past `now + 30 days` is cut to it.
 */
export const SNOOZE_KEYS = ["1d", "1w", "30d"] as const;
export type SnoozeKey = (typeof SNOOZE_KEYS)[number];
const SNOOZE_DAYS: Record<SnoozeKey, number> = { "1d": 1, "1w": 7, "30d": 30 };

export function snoozeUntil(key: SnoozeKey, today: { date: string; zone: string }, nowMs: number) {
  const endOfDay = startOfDayMs(shiftDate(today.date, SNOOZE_DAYS[key] + 1), today.zone);
  return new Date(Math.min(endOfDay, nowMs + SNOOZE_MAX_MS));
}

export interface SnoozeOption {
  key: SnoozeKey;
  until: TimeValue;
}

export async function snoozeOptionsFor(
  userId: string,
  clientZone: string | null
): Promise<SnoozeOption[]> {
  const today = await todayFor(userId, clientZone);
  const nowMs = clockNow().getTime();
  return SNOOZE_KEYS.map((key) => ({
    key,
    until: serializeTime(snoozeUntil(key, today, nowMs), today.zone),
  }));
}
