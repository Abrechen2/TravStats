import { describe, it, expect } from "@jest/globals";
import {
  judgeCover,
  coverDays,
  coveredByTripEntry,
  type CoverContext,
  type CoverVisit,
} from "../covered";

/**
 * The shared "already recorded" rule (forgejo#439). Freiburg, 11 Nov 2026:
 * 18 photos at "Stadtverwaltung Freiburg" on the trip "Dienstreise Freiburg",
 * 331 m from the own place "Rathaus Verw.geb., Freiburg", which has a visit
 * that day on that trip — and the finding stayed pending.
 */
const RATHAUS = { lat: 47.9961, lon: 7.8494 };
/** 331 m north of the Rathaus. */
const PHOTOS = { lat: RATHAUS.lat + 331 / 111_195, lon: RATHAUS.lon };
const TRIP = "trip-freiburg";
const ZONE = "Europe/Berlin";

const target = (over: Partial<Parameters<typeof judgeCover>[0]> = {}) => ({
  startAt: new Date("2026-11-11T12:10:00Z"),
  endAt: new Date("2026-11-11T12:55:00Z"),
  ...PHOTOS,
  zone: ZONE,
  tripId: TRIP,
  ...over,
});

const visit = (over: Partial<CoverVisit> = {}): CoverVisit => ({
  id: "visit-1",
  tripId: TRIP,
  visitedAt: new Date("2026-11-11T09:30:00Z"),
  visitedAtUtc: new Date("2026-11-11T08:30:00Z"),
  visitedZone: ZONE,
  visitedPrecision: "minute",
  place: { id: "place-1", name: "Rathaus Verw.geb., Freiburg", ...RATHAUS, category: "landmark" },
  ...over,
});

const ctx = (visits: CoverVisit[], extra: Partial<CoverContext> = {}): CoverContext => ({
  visits,
  lodgingStays: [],
  ...extra,
});

describe("judgeCover — forgejo#439", () => {
  it("covers the Freiburg finding: 331 m, same day, same trip", () => {
    const { covered } = judgeCover(target(), ctx([visit()]));
    expect(covered).toMatchObject({
      kind: "visit",
      id: "visit-1",
      placeId: "place-1",
      name: "Rathaus Verw.geb., Freiburg",
      day: "2026-11-11",
    });
    expect(covered!.distanceM).toBeGreaterThan(320);
    expect(covered!.distanceM).toBeLessThan(340);
  });

  it("is covered by a visit on no trip, but not by one on another trip", () => {
    expect(judgeCover(target(), ctx([visit({ tripId: null })])).covered).not.toBeNull();
    expect(judgeCover(target(), ctx([visit({ tripId: "other-trip" })])).covered).toBeNull();
  });

  it("is not covered by a visit the day before a same-day stop", () => {
    const dayBefore = visit({ visitedAtUtc: new Date("2026-11-10T08:30:00Z") });
    expect(judgeCover(target(), ctx([dayBefore])).covered).toBeNull();
  });

  it("reaches one day either side for an overnight finding", () => {
    const overnight = target({
      startAt: new Date("2026-11-11T18:00:00Z"),
      endAt: new Date("2026-11-12T09:00:00Z"),
    });
    expect([...coverDays(overnight)]).toEqual([
      "2026-11-11",
      "2026-11-12",
      "2026-11-10",
      "2026-11-13",
    ]);
    const dayBefore = visit({ visitedAtUtc: new Date("2026-11-10T08:30:00Z") });
    expect(judgeCover(overnight, ctx([dayBefore])).covered).not.toBeNull();
  });

  it("keeps a point venue tight: a restaurant 331 m away covers nothing", () => {
    const cafe = visit({
      place: { id: "p", name: "Café", ...RATHAUS, category: "restaurant" },
    });
    expect(judgeCover(target(), ctx([cafe])).covered).toBeNull();
  });

  it("does not cover beyond the venue radius", () => {
    const far = target({ lat: RATHAUS.lat + 450 / 111_195 });
    expect(judgeCover(far, ctx([visit()])).covered).toBeNull();
  });

  it("is covered by a flight from the airport that day", () => {
    const airport = { lat: 47.59, lon: 7.53 };
    const verdict = judgeCover(
      target({ ...airport, tripId: null }),
      ctx([], {
        flights: [
          {
            id: "f1",
            flightNumber: "LH123",
            status: "flown",
            departureTime: new Date("2026-11-11T13:30:00Z"),
            arrivalTime: new Date("2026-11-11T14:40:00Z"),
            depIata: "BSL",
            depLat: airport.lat + 0.003,
            depLon: airport.lon,
            arrIata: "HAM",
            arrLat: 53.63,
            arrLon: 9.99,
          },
        ],
      })
    );
    expect(verdict.covered).toMatchObject({ kind: "flight", id: "f1", name: "LH123 · BSL" });
  });

  it("names an own place within reach that lacks only the visit", () => {
    const verdict = judgeCover(
      target(),
      ctx([], { places: [{ id: "place-1", name: "Rathaus", ...RATHAUS, category: "landmark" }] })
    );
    expect(verdict.covered).toBeNull();
    expect(verdict.nearPlace).toMatchObject({ id: "place-1", name: "Rathaus" });
  });
});

describe("judgeCover — a hotel's check-out morning", () => {
  it("covers a morning stop at the hotel on the check-out day, read in the stop's zone", () => {
    // Prod 26.11.2026: check-out stored as local midnight (25.11. 23:00 UTC) in Vienna.
    const HOTEL = { lat: 47.1411, lon: 10.5482 };
    const stay = {
      id: "stay-1",
      tripId: null,
      checkIn: new Date("2026-11-24T23:00:00Z"),
      checkOut: new Date("2026-11-25T23:00:00Z"),
      checkInDate: null,
      checkOutDate: null,
      lodging: { id: "lodging-1", name: "Hotel Bruggner", ...HOTEL },
    };
    const morning = target({
      startAt: new Date("2026-11-26T06:56:00Z"),
      endAt: new Date("2026-11-26T07:51:00Z"),
      ...HOTEL,
      zone: "Europe/Vienna",
      tripId: null,
    });
    expect(judgeCover(morning, ctx([], { lodgingStays: [stay] })).covered).toMatchObject({
      kind: "lodging",
      day: "2026-11-26",
    });
  });
});

/**
 * Prod 2026-11-29: "Kockelscheuer" was still offered on the trip "Luxemburg mit dem Wohnmobil
 * 2026" for 26 Apr, the day the campsite stay held. The photos lay 5.6 km from the campsite pin
 * and the geocoder named the neighbourhood, which the stay's name contains.
 */
describe("a campsite stay covers what the trip already holds", () => {
  const CAMP = { lat: 49.620896, lon: 6.141171 };
  const metersNorth = (m: number) => ({ lat: CAMP.lat + m / 111_195, lon: CAMP.lon });
  const LUX_TRIP = "trip-lux";
  const stay = {
    id: "stay-1",
    tripId: LUX_TRIP,
    checkIn: null,
    checkOut: null,
    checkInDate: new Date("2026-04-25T00:00:00Z"),
    checkOutDate: new Date("2026-04-29T00:00:00Z"),
    lodging: { id: "l1", name: "Camping Kockelscheuer", ...CAMP },
  };
  const at = (pos: { lat: number; lon: number }, over = {}) => ({
    startAt: new Date("2026-04-26T10:02:00Z"),
    endAt: new Date("2026-04-26T10:21:00Z"),
    ...pos,
    zone: "Europe/Luxembourg",
    tripId: LUX_TRIP,
    ...over,
  });
  const ctx = (extra: Partial<CoverContext> = {}): CoverContext => ({
    visits: [],
    lodgingStays: [stay],
    ...extra,
  });

  it("covers a photo cluster at the stay's coordinates during the stay", () => {
    expect(judgeCover(at(CAMP), ctx()).covered).toMatchObject({ kind: "lodging", id: "stay-1" });
  });

  it("does not cover a cluster 2 km away that carries no name", () => {
    expect(judgeCover(at(metersNorth(2000)), ctx()).covered).toBeNull();
  });

  it("covers a cluster 5.6 km away that a lookup named after the stay", () => {
    const far = at(metersNorth(5600), { name: "Kockelscheuer" });
    expect(judgeCover(far, ctx()).covered).toMatchObject({
      kind: "lodging",
      name: "Camping Kockelscheuer",
    });
    expect(judgeCover({ ...far, name: "Forum" }, ctx()).covered).toBeNull();
  });

  it("does not cover on the name once the stay is over", () => {
    const late = at(metersNorth(5600), {
      name: "Kockelscheuer",
      startAt: new Date("2026-05-02T10:00:00Z"),
      endAt: new Date("2026-05-02T10:20:00Z"),
    });
    expect(judgeCover(late, ctx()).covered).toBeNull();
  });

  it("is covered by a stop of the trip at that point and day", () => {
    const stop = {
      id: "stop-1",
      tripId: LUX_TRIP,
      title: "Mittagspause",
      ...metersNorth(5600),
      startDate: new Date("2026-04-26T00:00:00Z"),
      endDate: null,
    };
    const c = ctx({ lodgingStays: [], tripStops: [stop] });
    expect(judgeCover(at(metersNorth(5700)), c).covered).toMatchObject({ kind: "stop" });
    expect(coveredByTripEntry(c, LUX_TRIP, metersNorth(5700), at(CAMP))).toMatchObject({
      kind: "stop",
    });
    expect(coveredByTripEntry(c, "other-trip", metersNorth(5700), at(CAMP))).toBeNull();
  });
});
