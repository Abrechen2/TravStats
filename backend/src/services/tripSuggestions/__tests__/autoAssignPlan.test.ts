import { planAutoAssign, reportOf, type AutoTrip } from "../autoAssignPlan";
import type { PresenceEntry } from "../types";

const SAN_ANTONIO = { lat: 29.42, lon: -98.49 };
const GALVESTON = { lat: 29.3, lon: -94.8 };
const NYC = { lat: 40.7, lon: -74 };

function entry(id: string, day: string, over: Partial<PresenceEntry> = {}): PresenceEntry {
  return {
    key: `place:${id}`,
    domain: "place",
    id,
    tripId: null,
    linkable: true,
    state: "happened",
    startDay: day,
    endDay: day,
    points: [{ ...SAN_ANTONIO, day, hour: 12 }],
    nights: [],
    label: id,
    city: null,
    country: "US",
    ...over,
  } as PresenceEntry;
}

const trip = (id: string, startDay: string, endDay: string, shared = false): AutoTrip => ({
  id,
  startDay,
  endDay,
  shared,
});
const anchor = (tripId: string) => entry("anchor", "2022-11-19", { tripId });
const TEXAS = trip("tx", "2022-11-18", "2022-11-28");

describe("auto-assign plan", () => {
  it("links a day tour inside exactly one trip whose country matches (the Texas case)", () => {
    const plan = planAutoAssign([anchor("tx"), entry("galveston", "2022-11-24")], [TEXAS]);
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({ tripId: "tx", reason: "country" });
  });

  it("does not link when two trips cover the day", () => {
    const plan = planAutoAssign(
      [anchor("tx"), entry("a", "2022-11-24")],
      [TEXAS, trip("other", "2022-11-20", "2022-11-30")]
    );
    expect(plan).toEqual([]);
  });

  it("does not link an entry that sticks out of the trip", () => {
    const plan = planAutoAssign(
      [anchor("tx"), entry("a", "2022-11-27", { endDay: "2022-11-29" })],
      [TEXAS]
    );
    expect(plan).toEqual([]);
  });

  it("does not link a foreign country far from the trip's entries", () => {
    const e = entry("far", "2022-11-24", {
      country: "CA",
      points: [{ ...NYC, day: "2022-11-24", hour: 9 }],
    });
    expect(planAutoAssign([anchor("tx"), e], [TEXAS])).toEqual([]);
  });

  it("links a country-less entry within 300 km of one of the trip's entries", () => {
    const e = entry("near", "2022-11-24", {
      country: null,
      points: [{ ...GALVESTON, day: "2022-11-24", hour: 9 }],
    });
    const far = entry("anchor", "2022-11-19", {
      tripId: "tx",
      country: null,
      points: [{ lat: 29.76, lon: -95.37, day: "2022-11-19", hour: 12 }],
    });
    expect(planAutoAssign([far, e], [TEXAS])[0]).toMatchObject({ reason: "near" });
  });

  it("offers nothing to compare against on a trip with no linked entry", () => {
    expect(planAutoAssign([entry("a", "2022-11-24")], [TEXAS])).toEqual([]);
  });

  it("never links an entry with an unknown zone or one that has not happened", () => {
    const plan = planAutoAssign(
      [
        anchor("tx"),
        entry("z", "2022-11-24", { zoneUnknown: true }),
        entry("p", "2022-11-24", { state: "planned" }),
      ],
      [TEXAS]
    );
    expect(plan).toEqual([]);
  });

  it("honours the ongoing window", () => {
    const plan = planAutoAssign([anchor("tx"), entry("old", "2022-11-24")], [TEXAS], {
      sinceDay: "2023-01-01",
    });
    expect(plan).toEqual([]);
  });

  it("keeps links into a shared trip in their own report section", () => {
    const shared = trip("tx", "2022-11-18", "2022-11-28", true);
    const report = reportOf(planAutoAssign([anchor("tx"), entry("g", "2022-11-24")], [shared]));
    expect(report.total).toBe(0);
    expect(report.shared.total).toBe(1);
    expect(report.sharedSample).toHaveLength(1);
  });
});
