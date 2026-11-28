import { describe, expect, it } from "@jest/globals";

import { conflictsOf } from "../linkMatch";
import { groupConflicts, pairIsAutomatic, settlePlan } from "../linkResolve";
import { stayZoneMismatch } from "../stayZoneAudit";

/**
 * The real link between two servers (2026-11-28) showed conflicts where the two copies held the
 * same thing in other bytes: a precision left empty on one side, a cruise's legs routed on two
 * servers, and a stay's zone named Amsterdam on one side and Berlin on the other.
 */

const at = (iso: string) => new Date(iso);

describe("time precision on the same instant (link 2026-11-28)", () => {
  const base = {
    departureTime: at("2024-05-01T08:30:00Z"),
    arrivalTime: at("2024-05-01T10:45:00Z"),
  };

  it("a flight time with an empty precision vs 'minute' on the same instant is no conflict", () => {
    const here = { ...base, depPrecision: null, arrPrecision: "" };
    const there = { ...base, depPrecision: "minute", arrPrecision: "minute" };
    expect(conflictsOf("flight", here, there)).toEqual([]);
  });

  it("the precision still counts when the instants differ", () => {
    const here = { ...base, depPrecision: null };
    const there = { ...base, departureTime: at("2024-05-01T09:00:00Z"), depPrecision: "minute" };
    expect(conflictsOf("flight", here, there).sort()).toEqual(["depPrecision", "departureTime"]);
  });

  it("a date-only side against a time of day on the same instant is settled by precision", () => {
    const here = { ...base, depPrecision: "day" };
    const there = { ...base, depPrecision: null };
    const conflicts = conflictsOf("flight", here, there);
    expect(conflicts).toEqual(["depPrecision"]);
    expect(pairIsAutomatic("flight", conflicts, here, there)).toBe(true);
    expect(settlePlan("flight", conflicts, here, there, "mine").theirs).toEqual(["depPrecision"]);
  });
});

describe("a cruise's computed legs compare by content (link 2026-11-28)", () => {
  const leg = (from: number, to: number, km: number, extra: Record<string, unknown> = {}) => ({
    ordinal: 0,
    fromPortId: from,
    toPortId: to,
    distanceKm: km,
    method: "eurostat",
    routerVersion: "v1",
    dataVersion: "2024",
    confidence: "medium",
    computedAt: at("2026-01-01T00:00:00Z"),
    ...extra,
  });
  const stops = [
    { portId: 1, dayNumber: 1 },
    { portId: 2, dayNumber: 2 },
    { portId: 3, dayNumber: 4 },
  ];

  it("an identical itinerary routed on two servers shows no conflict on legs", () => {
    const here = { stops, legs: [leg(1, 2, 312.4), leg(2, 3, 801)] };
    const there = {
      stops,
      legs: [
        leg(1, 2, 312.9, {
          ordinal: 1,
          routerVersion: "v2",
          dataVersion: "2025",
          confidence: "high",
          computedAt: at("2026-11-27T10:00:00Z"),
        }),
        leg(2, 3, 801, { ordinal: 2, computedAt: at("2026-11-27T10:00:00Z") }),
      ],
    };
    expect(conflictsOf("cruise", here, there)).toEqual([]);
  });

  it("legs that differ only in quality follow the quality rule, not the person", () => {
    const here = { stops, legs: [leg(1, 2, 300, { method: "haversine" }), leg(2, 3, 801)] };
    const there = { stops, legs: [leg(1, 2, 312), leg(2, 3, 801)] };
    const conflicts = conflictsOf("cruise", here, there);
    expect(conflicts).toEqual(["legs"]);
    expect(pairIsAutomatic("cruise", conflicts, here, there)).toBe(true);
    expect(settlePlan("cruise", conflicts, here, there, "mine")).toEqual({
      mine: [],
      theirs: ["legs"],
    });
  });

  it("a different port sequence is still a difference", () => {
    const here = { stops, legs: [leg(1, 2, 312), leg(2, 3, 801)] };
    const there = { stops, legs: [leg(1, 4, 312), leg(4, 3, 801)] };
    expect(conflictsOf("cruise", here, there)).toEqual(["legs"]);
  });

  it("hand-drawn lines equal to the metre are no conflict", () => {
    const line = (d: number) => [
      {
        fromPortId: 1,
        toPortId: 2,
        waypoints: [
          [10.123456 + d, 54.000001],
          [11.5, 55.25],
        ],
      },
    ];
    expect(conflictsOf("cruise", { legRoutes: line(0) }, { legRoutes: line(0.0000004) })).toEqual(
      []
    );
  });
});

describe("stay zones compare by instant (link 2026-11-28)", () => {
  const stay = (zone: string) => ({
    checkInAt: at("2024-07-01T13:00:00Z"),
    checkOutAt: at("2024-07-04T09:00:00Z"),
    checkInDate: at("2024-07-01T00:00:00Z"),
    checkOutDate: at("2024-07-04T00:00:00Z"),
    stayZone: zone,
    lodging: { name: "Hotel", lat: 52.37, lon: 4.9 }, // Amsterdam
  });

  it("Amsterdam vs Berlin with one offset over the stay is not a real conflict", () => {
    const here = stay("Europe/Berlin");
    const there = stay("Europe/Amsterdam");
    const conflicts = conflictsOf("lodgingStay", here, there);
    expect(conflicts).toEqual(["stayZone"]);
    const { groups } = groupConflicts("lodgingStay", conflicts, here, there);
    expect(groups.map((g) => g.real)).toEqual([false]);
    expect(pairIsAutomatic("lodgingStay", conflicts, here, there)).toBe(true);
  });

  it("'best' takes the zone that matches the lodging's coordinates", () => {
    const here = stay("Europe/Berlin");
    const there = stay("Europe/Amsterdam");
    expect(settlePlan("lodgingStay", ["stayZone"], here, there, "best")).toEqual({
      mine: [],
      theirs: ["stayZone"],
    });
    expect(settlePlan("lodgingStay", ["stayZone"], there, here, "best")).toEqual({
      mine: ["stayZone"],
      theirs: [],
    });
  });

  it("neither zone matching the coordinates keeps both", () => {
    const here = { ...stay("Europe/Berlin"), lodging: { lat: 48.2, lon: 16.37 } }; // Vienna
    const there = { ...stay("Europe/Amsterdam"), lodging: { lat: 48.2, lon: 16.37 } };
    expect(settlePlan("lodgingStay", ["stayZone"], here, there, "best")).toEqual({
      mine: [],
      theirs: [],
    });
    expect(pairIsAutomatic("lodgingStay", ["stayZone"], here, there)).toBe(true);
  });

  it("zones with another offset during the stay still need the person", () => {
    const here = stay("Europe/Berlin");
    const there = stay("Europe/London");
    const { groups } = groupConflicts("lodgingStay", ["stayZone"], here, there);
    expect(groups.map((g) => g.real)).toEqual([true]);
  });
});

describe("the stay-zone report (link 2026-11-28)", () => {
  const row = (zone: string, lat: number | null, lon: number | null) => ({
    id: "s1",
    userId: "u1",
    stayZone: zone,
    checkInAt: at("2024-07-01T13:00:00Z"),
    checkOutAt: at("2024-07-04T09:00:00Z"),
    checkInDate: null,
    checkOutDate: null,
    lodging: { name: "Hotel", lat, lon },
  });

  it("names a stay stored under Berlin whose house is in Amsterdam, as a same-offset mismatch", () => {
    expect(stayZoneMismatch(row("Europe/Berlin", 52.37, 4.9))).toMatchObject({
      stored: "Europe/Berlin",
      fromCoordinates: "Europe/Amsterdam",
      sameOffset: true,
    });
  });

  it("leaves a stay in its own zone, or without coordinates, alone", () => {
    expect(stayZoneMismatch(row("Europe/Amsterdam", 52.37, 4.9))).toBeNull();
    expect(stayZoneMismatch(row("Europe/Berlin", null, null))).toBeNull();
  });

  it("flags another offset", () => {
    expect(stayZoneMismatch(row("Europe/London", 52.37, 4.9))?.sameOffset).toBe(false);
  });
});

describe("better legs never settle another leg's real difference (Codex review)", () => {
  const leg = (from: number, to: number, km: number, method: string) => ({
    fromPortId: from,
    toPortId: to,
    distanceKm: km,
    method,
  });

  it("a routed leg here does not carry a different drawn leg there along with it", () => {
    const here = { legs: [leg(1, 2, 300, "eurostat"), leg(2, 3, 800, "manual_polyline")] };
    const there = { legs: [leg(1, 2, 290, "haversine"), leg(2, 3, 950, "manual_polyline")] };
    const conflicts = conflictsOf("cruise", here, there);
    expect(pairIsAutomatic("cruise", conflicts, here, there)).toBe(false);
  });
});
