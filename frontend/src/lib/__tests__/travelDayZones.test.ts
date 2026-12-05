import { describe, expect, it } from "vitest";
import { isSkippedDay, zoneAtOf } from "../travelDayZones";

const day = {
  zone: "Europe/Berlin",
  windows: [
    { fromAt: "2026-12-01T00:00:00Z", untilAt: "2026-12-02T00:00:00Z", zone: "Europe/Berlin" },
  ],
  zoneChanges: [{ at: "2026-12-01T12:00:00Z", from: "Europe/Berlin", to: "America/New_York" }],
};

describe("zoneAtOf", () => {
  it("reads a row after a zone change on the zone in force there, not the day's first zone", () => {
    const at = zoneAtOf(day);
    expect(at(Date.parse("2026-12-01T09:00:00Z"))).toBe("Europe/Berlin");
    expect(at(Date.parse("2026-12-01T15:00:00Z"))).toBe("America/New_York");
  });

  it("takes each window's own zone when a date repeats", () => {
    const at = zoneAtOf({
      zone: "Asia/Tokyo",
      zoneChanges: [],
      windows: [
        { fromAt: "2026-12-01T00:00:00Z", untilAt: "2026-12-01T04:00:00Z", zone: "Asia/Tokyo" },
        {
          fromAt: "2026-12-01T20:00:00Z",
          untilAt: "2026-12-02T08:00:00Z",
          zone: "America/Los_Angeles",
        },
      ],
    });
    expect(at(Date.parse("2026-12-01T21:00:00Z"))).toBe("America/Los_Angeles");
    expect(at(Date.parse("2026-12-01T01:00:00Z"))).toBe("Asia/Tokyo");
  });

  it("keeps today's single zone against an older server that sends neither field", () => {
    expect(zoneAtOf({ zone: "Europe/Berlin" })(0)).toBe("Europe/Berlin");
  });
});

describe("isSkippedDay", () => {
  it("is true only for an empty window list, never for an absent one", () => {
    expect(isSkippedDay({ windows: [] })).toBe(true);
    expect(isSkippedDay({})).toBe(false);
  });
});
