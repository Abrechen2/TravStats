import { zoneEvidenceDays } from "../dirtyDays";

describe("zoneEvidenceDays", () => {
  it("marks no day that has not begun anywhere yet (forgejo#457)", () => {
    // 09:00Z on the 29th: the 30th begins at 10:00Z in UTC+14.
    expect(zoneEvidenceDays(["2026-12-29"], Date.parse("2026-12-29T09:00:00Z"))).toEqual([
      "2026-12-28",
      "2026-12-29",
    ]);
    expect(zoneEvidenceDays(["2026-12-29"], Date.parse("2026-12-29T10:00:00Z"))).toEqual([
      "2026-12-28",
      "2026-12-29",
      "2026-12-30",
    ]);
  });

  it("keeps the whole D-1 to D+8 span for a day in the past", () => {
    const days = zoneEvidenceDays(["2026-11-10"], Date.parse("2026-12-29T09:00:00Z"));
    expect(days).toHaveLength(10);
    expect(days[0]).toBe("2026-11-09");
    expect(days[9]).toBe("2026-11-18");
  });

  it("keeps future days for a confirmed zone, which may belong to a future booking", () => {
    const days = zoneEvidenceDays(["2099-03-10"]);
    expect([days[0], days[9]]).toEqual(["2099-03-09", "2099-03-18"]);
  });

  it("keeps a named day even when a phone's clock runs ahead", () => {
    expect(zoneEvidenceDays(["2027-01-05"], Date.parse("2026-12-29T09:00:00Z"))).toEqual([
      "2027-01-04",
      "2027-01-05",
    ]);
  });
});
