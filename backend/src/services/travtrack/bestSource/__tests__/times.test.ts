import { offsetDisplay, withDaySourceTimes, withQuestionableTimes } from "../times";

describe("day-source display figures (S1c)", () => {
  it("formats a clock offset as a signed hh:mm, half hours included", () => {
    expect(offsetDisplay(7200)).toBe("+02:00");
    expect(offsetDisplay(-19800)).toBe("-05:30");
    expect(offsetDisplay(0)).toBe("+00:00");
    expect(offsetDisplay(20700)).toBe("+05:45");
  });

  it("adds the display offset beside offsetS, and null stays null", () => {
    const base = { segments: [], bridges: [], breaks: [] as Array<[number, number]> };
    const withOffset = withDaySourceTimes(
      { ...base, clockOffset: { source: "a", relativeTo: "b", offsetS: 3600 } },
      "2026-08-10",
      "UTC"
    );
    expect(withOffset.clockOffset).toMatchObject({ offsetS: 3600, offsetDisplay: "+01:00" });
    expect(
      withDaySourceTimes({ ...base, clockOffset: null }, "2026-08-10", "UTC").clockOffset
    ).toBeNull();
  });

  it("questionable pages say their size and the next page, null on the last", () => {
    const page = { total: 250, days: [] as Array<{ date: string }> };
    expect(withQuestionableTimes(page, "UTC", 0, 100)).toMatchObject({
      pageSize: 100,
      nextPage: 1,
    });
    expect(withQuestionableTimes(page, "UTC", 2, 100).nextPage).toBeNull();
    expect(withQuestionableTimes({ total: 100, days: [] }, "UTC", 0, 100).nextPage).toBeNull();
  });
});
