import {
  cruiseDayFields,
  daysUntilDay,
  entryTravelDay,
  isoSpanDayFields,
  stayDayFields,
  spanLength,
  stayNight,
  widgetDays,
} from "../entryDay";

const d = (day: string) => new Date(`${day}T00:00:00Z`);
const today = (date: string) => ({ date, zone: "Pacific/Kiritimati" });

describe("entry day figures", () => {
  it("daysUntil counts calendar days, 0 today, and abstains after the start", () => {
    expect(daysUntilDay("2026-12-10", "2026-12-08")).toBe(2);
    expect(daysUntilDay("2026-12-10", "2026-12-10")).toBe(0);
    expect(daysUntilDay("2026-12-10", "2026-12-11")).toBeNull();
    expect(daysUntilDay(null, "2026-12-11")).toBeNull();
  });

  it("a stay's night is N of M for check-in..day before check-out, never on check-out day", () => {
    const stay = { startDay: d("2026-12-10"), endDay: d("2026-12-13") };
    expect(stayNight(stay, today("2026-12-09"))).toBeNull();
    expect(stayNight(stay, today("2026-12-10"))).toEqual({ n: 1, m: 3 });
    expect(stayNight(stay, today("2026-12-12"))).toEqual({ n: 3, m: 3 });
    expect(stayNight(stay, today("2026-12-13"))).toBeNull();
    // Same-day stay: no night at all.
    expect(
      stayNight({ startDay: d("2026-12-10"), endDay: d("2026-12-10") }, today("2026-12-10"))
    ).toBeNull();
  });

  it("a stay is under way on the check-out day (travelDay) but has no night then", () => {
    const f = stayDayFields(
      {
        checkInDate: d("2026-12-10"),
        checkOutDate: d("2026-12-13"),
        checkIn: null,
        checkOut: null,
      },
      today("2026-12-13")
    );
    expect(f.travelDay).toEqual({ n: 4, m: 4, today: "2026-12-13", zone: "Pacific/Kiritimati" });
    expect(f.night).toBeNull();
    expect(f.daysUntil).toBeNull();
  });

  it("a dateless span has no travelDay and no countdown, never zeros", () => {
    expect(entryTravelDay({ startDay: null, endDay: null }, today("2026-12-10"))).toBeNull();
    expect(isoSpanDayFields(null, null, today("2026-12-10"))).toEqual({
      travelDay: null,
      daysUntil: null,
      days: null,
    });
  });

  it("spanLength abstains on an open or inverted span and counts both ends for days", () => {
    expect(spanLength("2026-03-01", "2026-03-04")).toEqual({ days: 4, nights: 3 });
    expect(spanLength("2026-03-01", "2026-03-01")).toEqual({ days: 1, nights: 0 });
    expect(spanLength("2026-03-04", "2026-03-01")).toBeNull();
    expect(spanLength("2026-03-01", null)).toBeNull();
  });

  it("widgetDays gives seven rows from the traveller's midnight, the countdown read on each day", () => {
    const rows = widgetDays(
      { date: "2026-12-10", zone: "Pacific/Kiritimati" },
      "2026-12-12",
      "2026-12-13"
    );
    expect(rows).toHaveLength(7);
    expect(rows[0].fromUtc).toBe("2026-12-09T10:00:00.000Z");
    expect(rows.map((r) => r.daysUntil)).toEqual([2, 1, 0, null, null, null, null]);
    expect(rows.map((r) => r.travelDay)).toEqual([
      null,
      null,
      { n: 1, m: 2 },
      { n: 2, m: 2 },
      null,
      null,
      null,
    ]);
  });

  it("a cruise counts its own days by the stops' dayNumber", () => {
    const f = cruiseDayFields(
      {
        startDay: d("2026-12-01"),
        endDay: d("2026-12-08"),
        stops: [
          { dayNumber: 1, date: d("2026-12-01"), stopDate: d("2026-12-01"), isAtSea: false },
          { dayNumber: 3, date: d("2026-12-04"), stopDate: d("2026-12-04"), isAtSea: false },
        ],
      },
      today("2026-12-04")
    );
    expect(f.travelDay).toMatchObject({ n: 3, m: 8, today: "2026-12-04" });
    expect(f.daysUntil).toBeNull();
  });

  it("a roadtrip span read from ISO instants", () => {
    const f = isoSpanDayFields(
      "2026-12-10T00:00:00.000Z",
      "2026-12-12T00:00:00.000Z",
      today("2026-12-09")
    );
    expect(f).toEqual({ travelDay: null, daysUntil: 1, days: 3 });
    expect(
      isoSpanDayFields("2026-12-10T00:00:00.000Z", "2026-12-12T00:00:00.000Z", today("2026-12-11"))
        .travelDay
    ).toMatchObject({ n: 2, m: 3 });
  });
});
