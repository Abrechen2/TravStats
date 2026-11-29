import { hotelsFigure, type DayRow } from "../figures";

/** Figures read only the period's rows: an entry across the year's edge is measured on its part inside. */
describe("time-at-places figures", () => {
  it("a stay across New Year is measured on its days inside the year (codex P2)", () => {
    const row = (day: string): DayRow => ({
      day,
      coveredMs: 20 * 3_600_000,
      totals: { "stay:s1": 10 * 3_600_000 },
      sessionIds: { "stay:s1": ["x"] },
    });
    const p = {
      days: ["2027-01-01", "2027-01-02", "2027-01-03"],
      rows: new Map([
        ["2027-01-01", row("2027-01-01")],
        ["2027-01-02", row("2027-01-02")],
      ]),
    };
    const f = hotelsFigure(p, [
      { id: "s1", name: "Hotel", fromDay: "2026-12-28", untilDay: "2027-01-02", nights: 5 },
    ]);
    expect(f.stays[0].coverage).toEqual({ measuredDays: 2, totalDays: 2 });
    expect(f.stays[0].value).toEqual({ nights: 5, presenceMs: 20 * 3_600_000 });
  });
});
