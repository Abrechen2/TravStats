import { toLocal } from "../../shared/time/instant";
import { profileZoneOf } from "../../shared/time/profileZone";
import { readCalendarDisplay, type CalendarDisplayEvent } from "./calendarEvidenceCache";
import { addDays, daysBetween } from "./time";
import type { TripSuggestion } from "./types";

/**
 * The calendar strip of a calendar-backed trip card (owner 2026-12-05): the days from first to
 * last plus one on either side, each with the business events of the account's own calendars and
 * the entries the suggestion would attach — instead of "7 Kalendertermine Kunden".
 *
 * Read from the evidence cache only (`calendarEvidenceCache.ts`): opening the inbox never waits
 * for a calendar read. A card the cache does not cover yet simply has no strip. The titles go to
 * the account's own client in this answer and nowhere else.
 */

export const CALENDAR_DAYS_MAX = 14;
export const CALENDAR_EVENTS_PER_DAY = 6;

export interface CalendarDayEvent {
  title: string;
  calendar: string;
  allDay: boolean;
  /** Local "HH:mm" in the profile zone; null for an all-day event. */
  from: string | null;
  until: string | null;
}

export interface CalendarDayVisit {
  key: string;
  domain: string;
  label: string;
}

export interface CalendarStripDay {
  day: string;
  events: CalendarDayEvent[];
  /** Events of this day beyond `CALENDAR_EVENTS_PER_DAY`. */
  more: number;
  visits: CalendarDayVisit[];
}

const clock = (ms: number, zone: string): string => toLocal(new Date(ms), zone).local.slice(11, 16);

/** The strip for one suggestion, pure. */
export function buildCalendarDays(
  s: Pick<TripSuggestion, "startDay" | "endDay" | "members">,
  events: readonly CalendarDisplayEvent[],
  zone: string
): CalendarStripDay[] {
  const days = daysBetween(addDays(s.startDay, -1), addDays(s.endDay, 2)).slice(
    0,
    CALENDAR_DAYS_MAX
  );
  return days.map((day) => {
    const all = events
      .filter((e) => e.days.includes(day))
      .sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.startMs - b.startMs);
    return {
      day,
      events: all.slice(0, CALENDAR_EVENTS_PER_DAY).map((e) => ({
        title: e.title,
        calendar: e.calendar,
        allDay: e.allDay,
        from: e.allDay ? null : clock(e.startMs, zone),
        until: e.allDay ? null : clock(e.endMs, zone),
      })),
      more: Math.max(0, all.length - CALENDAR_EVENTS_PER_DAY),
      visits: s.members
        .filter((m) => m.startDay <= day && m.endDay >= day)
        .map((m) => ({ key: m.key, domain: m.domain, label: m.label })),
    };
  });
}

/** Adds `calendarDays` to every calendar-backed suggestion the cache covers. */
export async function withCalendarDays<T extends TripSuggestion>(
  userId: string,
  suggestions: readonly T[]
): Promise<(T & { calendarDays?: CalendarStripDay[] })[]> {
  const backed = suggestions.filter((s) => (s.evidence?.calendar ?? 0) > 0);
  if (backed.length === 0) return [...suggestions];
  const { zone } = await profileZoneOf(userId);
  return suggestions.map((s) => {
    if ((s.evidence?.calendar ?? 0) === 0) return s;
    // The cache reads three days of slack around the range it was asked for, so the card's own
    // span being covered means its edge days are too.
    const events = readCalendarDisplay(userId, { fromDay: s.startDay, toDay: s.endDay });
    return events ? { ...s, calendarDays: buildCalendarDays(s, events, zone) } : s;
  });
}
