import { describe, it, expect } from "@jest/globals";
import { chargerNearby } from "../learnedKind";

/**
 * "Laden" is preselected for a short stop at a rest area or charging park
 * (owner, 2026-12-11): a motorway stop was offered as the restaurant beside
 * the charger, which was only listed as an alternative.
 */
const MIN = 60_000;
const evidence = (over: Record<string, unknown> = {}) => ({
  visit: {
    durationMs: 21 * MIN,
    distanceM: 36,
    venue: { name: "Rasthaus", type: "restaurant" },
    alternatives: [
      { name: "Kaffeebar", type: "cafe", distanceM: 38 },
      { name: "Schnelllader B", type: "charging_station", distanceM: 59 },
      { name: "Schnelllader A", type: "charging_station", distanceM: 49 },
    ],
    ...over,
  },
});

describe("chargerNearby", () => {
  it("names the nearest charging station beside the chosen venue", () => {
    expect(chargerNearby(evidence())).toEqual({ name: "Schnelllader A" });
  });
  it("names the venue itself when it is the charger", () => {
    const venue = { name: "Ladepark Nord", type: "charging_station" };
    expect(chargerNearby(evidence({ venue }))).toEqual({ name: "Ladepark Nord" });
  });
  it("takes a motorway rest area even without a mapped charger", () => {
    const venue = { name: "Rastplatz Sued", type: "rest_area" };
    expect(chargerNearby(evidence({ venue, alternatives: [] }))).toEqual({
      name: "Rastplatz Sued",
    });
  });
  it("abstains past 40 minutes, past 100 m, and without a stop", () => {
    expect(chargerNearby(evidence({ durationMs: 41 * MIN }))).toBeNull();
    const far = [{ name: "Fern", type: "charging_station", distanceM: 101 }];
    expect(chargerNearby(evidence({ alternatives: far }))).toBeNull();
    expect(chargerNearby({})).toBeNull();
    expect(chargerNearby(null)).toBeNull();
  });
});
