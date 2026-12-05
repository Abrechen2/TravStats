import * as travelDay from "../time/travelDay";
import { dayBeginsIn } from "../statusDerivation";

describe("dayBeginsIn memo (stats slowed 10x when every stay rescanned its day)", () => {
  it("scans a (date, zone) once, and answers exactly what startOfDayMs answers", () => {
    const spy = jest.spyOn(travelDay, "startOfDayMs");
    try {
      const anchor = new Date("2031-03-30T00:00:00Z"); // a DST changeover in Europe/Berlin
      const first = dayBeginsIn(anchor, "Europe/Berlin");
      const second = dayBeginsIn(new Date(anchor), "Europe/Berlin");
      expect(second.getTime()).toBe(first.getTime());
      expect(first.getTime()).toBe(travelDay.startOfDayMs("2031-03-30", "Europe/Berlin"));
      // Two calls through dayBeginsIn, one scan (the third is the direct comparison above).
      expect(spy).toHaveBeenCalledTimes(2);
      expect(dayBeginsIn(anchor, "Asia/Tokyo").getTime()).not.toBe(first.getTime());
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps the anchor for no zone or an unknown one", () => {
    const anchor = new Date("2031-03-30T00:00:00Z");
    expect(dayBeginsIn(anchor, null)).toBe(anchor);
    expect(dayBeginsIn(anchor, "Not/AZone")).toBe(anchor);
  });
});
