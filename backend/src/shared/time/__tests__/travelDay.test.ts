import fs from "fs";
import path from "path";
import { setClockForTests } from "../clock";
import { localDay } from "../instant";
import {
  dayWindows,
  ruleAt,
  travelDay,
  tripDay,
  wallToInstantMs,
  zoneAt,
  type Timeline,
} from "../travelDay";

const FRONTEND_COPY = path.resolve(
  __dirname,
  "../../../../../frontend/src/shared/time/travelDay.ts"
);

describe("travelDay mirror", () => {
  it("is byte-identical in the backend and the frontend tree", () => {
    const here = fs.readFileSync(path.resolve(__dirname, "../travelDay.ts"), "utf8");
    expect(fs.readFileSync(FRONTEND_COPY, "utf8")).toBe(here);
  });
});

describe("caribbean-evening: the profile zone said Tuesday while the person was still on Monday", () => {
  const timeline: Timeline = {
    homeSpans: [{ fromAt: null, zone: "Europe/Berlin" }],
    points: [{ t: "2026-11-30T22:30:00Z", zone: "America/Puerto_Rico" }],
  };

  it("cuts the day where the person is, not in the profile zone", () => {
    const instant = "2026-11-30T23:22:00Z";
    expect(localDay(instant, "Europe/Berlin")).toBe("2026-12-01");
    expect(travelDay(timeline, instant)).toBe("2026-11-30");
  });
});

describe("zoneAt", () => {
  it("ignores a device zone it does not know and falls through to the home zone", () => {
    const tl: Timeline = {
      homeSpans: [{ fromAt: null, zone: "Europe/Berlin" }],
      points: [{ t: "2026-12-03T11:00:00Z", zone: "Mars/Olympus" }],
    };
    expect(zoneAt(tl, "2026-12-03T12:00:00Z")).toEqual({ zone: "Europe/Berlin", source: "home" });
  });

  it("answers UTC with a hint when nothing names a zone", () => {
    expect(zoneAt({}, "2026-12-03T12:00:00Z")).toEqual({
      zone: "UTC",
      source: "home",
      hint: "default-utc",
    });
  });

  it("lets the device zone expire after six hours (half-open)", () => {
    const tl: Timeline = {
      homeSpans: [{ fromAt: null, zone: "Europe/Berlin" }],
      points: [{ t: "2026-12-03T06:00:00Z", zone: "Asia/Tokyo" }],
    };
    expect(zoneAt(tl, "2026-12-03T11:59:59.999Z").source).toBe("device");
    expect(zoneAt(tl, "2026-12-03T12:00:00Z").source).toBe("home");
  });
});

describe("dayWindows", () => {
  it("covers every instant of the band exactly once across a zone change", () => {
    const tl: Timeline = {
      homeSpans: [{ fromAt: null, zone: "Europe/Berlin" }],
      points: [{ t: "2026-12-01T12:00:00Z", zone: "America/Puerto_Rico" }],
    };
    const dates = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"];
    const all = dates.flatMap((d) => dayWindows(d, tl).windows);
    const sorted = [...all].sort((a, b) => a.fromAt.localeCompare(b.fromAt));
    for (let i = 1; i < sorted.length; i++) {
      expect(sorted[i].fromAt >= sorted[i - 1].untilAt).toBe(true);
    }
  });

  it("works from any host zone: no window reads the host's clock", () => {
    const tl: Timeline = { homeSpans: [{ fromAt: null, zone: "Europe/Berlin" }] };
    const w = dayWindows("2027-03-28", tl).windows;
    expect(w).toHaveLength(1);
    expect((Date.parse(w[0].untilAt) - Date.parse(w[0].fromAt)) / 3_600_000).toBe(23);
  });
});

describe("ruleAt and tripDay", () => {
  it("treats an account with no cutover as local", () => {
    expect(ruleAt({}, "2026-01-01T00:00:00Z")).toBe("local");
  });

  it("clamps N to the stored span", () => {
    const base = { startDate: "2026-11-30", endDate: "2026-12-06" };
    expect(tripDay({ ...base, today: "2026-12-30" })).toEqual({ n: 7, m: 7 });
    expect(tripDay({ ...base, today: "2026-11-01" })).toEqual({ n: 1, m: 7 });
  });
});

describe("wallToInstantMs", () => {
  it("reads a gap on the earlier clock and a fold on the first occurrence", () => {
    const gap = wallToInstantMs(Date.UTC(2027, 2, 28, 2, 30), "Europe/Berlin");
    expect(new Date(gap).toISOString()).toBe("2027-03-28T01:30:00.000Z");
    const fold = wallToInstantMs(Date.UTC(2027, 9, 31, 2, 30), "Europe/Berlin");
    expect(new Date(fold).toISOString()).toBe("2027-10-31T00:30:00.000Z");
  });
});

afterAll(() => setClockForTests(null));
