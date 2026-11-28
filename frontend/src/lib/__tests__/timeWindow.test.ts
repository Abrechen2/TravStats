import { describe, expect, it } from "vitest";
import { isInTimeWindow, partitionByWindow, type TimeWindow } from "../timeWindow";

const y = (year: number): TimeWindow => ({
  from: Date.UTC(year, 0, 1),
  to: Date.UTC(year, 11, 31, 23, 59, 59, 999),
});

describe("isInTimeWindow", () => {
  it("lets everything through while no window is active", () => {
    expect(isInTimeWindow(null, "2024-05-01T10:00:00Z")).toBe(true);
    expect(isInTimeWindow(null, null)).toBe(true);
  });

  it("keeps a point only inside the window (1998 hides a 2024 entry)", () => {
    expect(isInTimeWindow(y(1998), "1998-06-01T00:00:00Z")).toBe(true);
    expect(isInTimeWindow(y(1998), "2024-06-01T00:00:00Z")).toBe(false);
  });

  it("keeps a span that overlaps the window, even when it starts before it", () => {
    expect(isInTimeWindow(y(2005), "2004-12-28", "2005-01-03")).toBe(true);
    expect(isInTimeWindow(y(2005), "2004-12-20", "2004-12-31")).toBe(false);
  });

  it("counts a bare end day as the whole day", () => {
    expect(
      isInTimeWindow(
        { from: Date.UTC(2005, 0, 1, 12), to: Date.UTC(2005, 0, 2) },
        "2004-12-30",
        "2005-01-01"
      )
    ).toBe(true);
  });

  it("covers the whole day for midnight-UTC instants and day-only points (Codex P2)", () => {
    const noon = { from: Date.UTC(2005, 5, 3, 12), to: Date.UTC(2005, 5, 4) };
    expect(isInTimeWindow(noon, "2005-06-01T00:00:00.000Z", "2005-06-03T00:00:00.000Z")).toBe(true);
    expect(isInTimeWindow(noon, "2005-06-03T00:00:00.000Z", null)).toBe(true);
    expect(isInTimeWindow(noon, "2005-06-03T08:00:00Z", null)).toBe(false);
  });

  it("hides an entry without a usable date while a window is active", () => {
    expect(isInTimeWindow(y(1998), null)).toBe(false);
    expect(isInTimeWindow(y(1998), undefined, "1998-01-02")).toBe(false);
    expect(isInTimeWindow(y(1998), "not a date")).toBe(false);
  });

  it("treats a live window (open start) as 'up to the cursor'", () => {
    const live: TimeWindow = { from: Number.NEGATIVE_INFINITY, to: Date.UTC(2005, 5, 1) };
    expect(isInTimeWindow(live, "1999-01-01")).toBe(true);
    expect(isInTimeWindow(live, "2006-01-01")).toBe(false);
  });
});

describe("partitionByWindow", () => {
  const items = [
    { id: "a", at: ["1998-03-01"] },
    { id: "b", at: ["2024-03-01"] },
    { id: "undated", at: [null] },
    { id: "wishlist", at: [] as (string | null)[] },
  ];
  const ranges = (i: (typeof items)[number]) => i.at.map((s) => [s] as const);

  it("shows the dated match, counts the undated, and drops the record-less silently", () => {
    const { shown, undated } = partitionByWindow(items, y(1998), ranges);
    expect(shown.map((i) => i.id)).toEqual(["a"]);
    expect(undated).toBe(1);
  });

  it("returns everything and counts nothing without a window", () => {
    const { shown, undated } = partitionByWindow(items, null, ranges);
    expect(shown).toHaveLength(4);
    expect(undated).toBe(0);
  });
});
