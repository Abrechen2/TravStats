import { describe, expect, it } from "@jest/globals";

import { buildCalendarDays, CALENDAR_DAYS_MAX, CALENDAR_EVENTS_PER_DAY } from "../calendarDays";
import type { CalendarDisplayEvent } from "../calendarEvidenceCache";
import type { TripSuggestionMember } from "../types";

/**
 * The calendar strip (owner 2026-12-05): a card shows the trip's days with the business events
 * and the entries it would attach, instead of "7 Kalendertermine Kunden".
 */

const member = (key: string, startDay: string, endDay = startDay): TripSuggestionMember => ({
  key,
  domain: "place",
  id: key,
  label: `Visit ${key}`,
  startDay,
  endDay,
  planned: false,
});

const event = (title: string, day: string, hour: number, allDay = false): CalendarDisplayEvent => ({
  days: [day],
  title,
  calendar: "Kunden",
  allDay,
  startMs: Date.parse(`${day}T${String(hour).padStart(2, "0")}:00:00Z`),
  endMs: Date.parse(`${day}T${String(hour + 1).padStart(2, "0")}:30:00Z`),
});

describe("buildCalendarDays", () => {
  it("lists first day − 1 to last day + 1 with each day's events and the visits it would attach", () => {
    const days = buildCalendarDays(
      { startDay: "2024-07-04", endDay: "2024-07-05", members: [member("p1", "2024-07-05")] },
      [event("Wartung Müller", "2024-07-05", 7), event("Anreise", "2024-07-04", 0, true)],
      "Europe/Berlin"
    );
    expect(days.map((d) => d.day)).toEqual([
      "2024-07-03",
      "2024-07-04",
      "2024-07-05",
      "2024-07-06",
    ]);
    expect(days[1].events).toEqual([
      { title: "Anreise", calendar: "Kunden", allDay: true, from: null, until: null },
    ]);
    // 07:00Z is 09:00 in Berlin in July: the strip speaks the profile zone.
    expect(days[2].events).toEqual([
      { title: "Wartung Müller", calendar: "Kunden", allDay: false, from: "09:00", until: "10:30" },
    ]);
    expect(days[2].visits).toEqual([{ key: "p1", domain: "place", label: "Visit p1" }]);
    expect(days[0]).toEqual({ day: "2024-07-03", events: [], more: 0, visits: [] });
  });

  it("caps a day at six events with a +N count and the strip at fourteen days", () => {
    const busy = Array.from({ length: 9 }, (_, i) => event(`E${i}`, "2024-01-02", 6 + i));
    const days = buildCalendarDays(
      { startDay: "2024-01-02", endDay: "2024-02-20", members: [] },
      busy,
      "UTC"
    );
    expect(days).toHaveLength(CALENDAR_DAYS_MAX);
    expect(days[1].events).toHaveLength(CALENDAR_EVENTS_PER_DAY);
    expect(days[1].events.map((e) => e.title)).toEqual(["E0", "E1", "E2", "E3", "E4", "E5"]);
    expect(days[1].more).toBe(3);
  });
});
