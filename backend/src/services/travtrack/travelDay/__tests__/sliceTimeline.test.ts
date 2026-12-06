jest.mock("../../../../db", () => ({ prisma: {} }));

import {
  dayWindows,
  zoneAt,
  type Timeline,
  type TimelineEntry,
  type TimelineFlight,
} from "../../../../shared/time/travelDay";
import { sliceTimeline } from "../timeline";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const ZONES = ["Europe/Berlin", "America/New_York", "Asia/Tokyo", "Pacific/Auckland", "UTC"];

const iso = (ms: number): string => new Date(ms).toISOString();
const day = (ms: number): string => iso(ms).slice(0, 10);

/** Ten years of a stay every few days and a flight every week, plus one cruise with a long crossing. */
function history(): Timeline {
  const start = Date.parse("2015-01-01T00:00:00.000Z");
  const entries: TimelineEntry[] = [];
  const flights: TimelineFlight[] = [];
  for (let i = 0; i < 1200; i++) {
    const from = start + i * 3 * DAY_MS;
    const zone = ZONES[i % ZONES.length];
    entries.push({ kind: "lodging", zone, fromDate: day(from), lastDate: day(from + DAY_MS) });
    if (i % 2 === 0) {
      const dep = from + 10 * HOUR_MS;
      flights.push({
        semantics: "REAL",
        depAt: iso(dep),
        arrAt: iso(dep + 9 * HOUR_MS),
        depZone: zone,
        arrZone: ZONES[(i + 1) % ZONES.length],
      });
    }
    if (i % 7 === 0) flights.push({ semantics: "DATE_ONLY", date: day(from), arrZone: zone });
  }
  // The port is twelve days before the sea day read below: its clock must still carry over.
  entries.push({
    kind: "cruiseStop",
    zone: "Atlantic/Madeira",
    fromDate: "2024-03-01",
    lastDate: "2024-03-01",
  });
  for (let d = 2; d <= 14; d++) {
    const date = `2024-03-${String(d).padStart(2, "0")}`;
    entries.push({ kind: "seaDay", zone: null, fromDate: date, lastDate: date });
  }
  return {
    entries,
    flights,
    points: [],
    homeSpans: [{ fromAt: null, zone: "Europe/Berlin" }],
  };
}

/** The band `travelDaysOf` reads for a date (read.ts `bandOf`). */
const bandOf = (date: string): { fromMs: number; untilMs: number } => {
  const s = Date.parse(`${date}T00:00:00.000Z`);
  return { fromMs: s - 14 * HOUR_MS, untilMs: s + DAY_MS + 12 * HOUR_MS };
};

describe("sliceTimeline", () => {
  it("cuts flights and entries to the band, so a long read costs per day, not per history", () => {
    const tl = history();
    const band = bandOf("2020-06-15");
    const sliced = sliceTimeline(tl, band.fromMs, band.untilMs);
    // Before the fix every one of the 1,214 entries and ~770 flights went into every day's chain.
    expect(sliced.entries?.length).toBeLessThan(20);
    expect(sliced.flights?.length).toBeLessThan(20);
  });

  it("answers every date exactly as the whole timeline does", () => {
    const tl = history();
    const dates = [
      "2015-01-01",
      "2016-02-29",
      "2018-07-04",
      "2020-06-15",
      "2021-03-28",
      "2023-10-29",
      "2024-03-01",
      "2024-03-13", // sea day, port twelve days back
      "2024-03-14",
      "2024-12-31",
    ];
    for (const date of dates) {
      const band = bandOf(date);
      const sliced = sliceTimeline(tl, band.fromMs, band.untilMs);
      expect(dayWindows(date, sliced, {}, { legacyCut: "utc" })).toEqual(
        dayWindows(date, tl, {}, { legacyCut: "utc" })
      );
      const noon = Date.parse(`${date}T12:00:00.000Z`);
      expect(zoneAt(sliced, noon)).toEqual(zoneAt(tl, noon));
    }
  });
});
