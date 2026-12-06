import { cruiseStopTimes } from "../timesDto";
import { findReversedStayDates } from "../../dataQuality/checks/stayDatesReversed";

const stop = (extra: Record<string, unknown>) => ({
  date: null,
  stopDate: new Date("2026-07-01T00:00:00Z"),
  stopZone: "Europe/Lisbon",
  arrivalTime: null,
  departureTime: null,
  arrivalUtc: null,
  departureUtc: null,
  timePrecision: null,
  allAboardTime: "17:30",
  ...extra,
});

describe("cruise allAboard and the reversed-stay finding carry the time model's shape", () => {
  it("all-aboard is the stop's day plus HH:mm read on the port's clock", () => {
    expect(cruiseStopTimes(stop({})).allAboard).toMatchObject({
      utc: "2026-07-01T16:30:00.000Z",
      zone: "Europe/Lisbon",
      offset: "+01:00",
      local: "2026-07-01T17:30:00",
    });
  });

  it("is null, not a UTC guess, when the port's zone, the day or the time is missing", () => {
    expect(cruiseStopTimes(stop({ stopZone: null })).allAboard).toBeNull();
    expect(cruiseStopTimes(stop({ stopDate: null })).allAboard).toBeNull();
    expect(cruiseStopTimes(stop({ allAboardTime: null })).allAboard).toBeNull();
    expect(cruiseStopTimes(stop({ allAboardTime: "25:99" })).allAboard).toBeNull();
  });

  it("stay_dates_reversed details carry times.checkIn/checkOut beside the bare strings", () => {
    const [finding] = findReversedStayDates([
      {
        id: "l1",
        stays: [
          {
            id: "s1",
            checkIn: new Date("2026-07-10T00:00:00Z"),
            checkOut: new Date("2026-07-05T00:00:00Z"),
            checkInDate: new Date("2026-07-10T00:00:00Z"),
            checkOutDate: new Date("2026-07-05T00:00:00Z"),
            stayZone: "Europe/Berlin",
          },
        ],
      },
    ]);
    const detail = (finding.details as { stays: Array<Record<string, unknown>> }).stays[0];
    expect(detail.checkIn).toBe("2026-07-10T00:00:00.000Z");
    expect(detail.times).toEqual({
      checkIn: { date: "2026-07-10", zone: "Europe/Berlin", precision: "day" },
      checkOut: { date: "2026-07-05", zone: "Europe/Berlin", precision: "day" },
    });
  });
});
