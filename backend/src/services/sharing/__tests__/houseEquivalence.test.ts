import { describe, expect, it } from "@jest/globals";

import { equivalentFact, filledHouse, sameHouse } from "../houseEquivalence";
import { conflictsOf } from "../linkMatch";

/**
 * rc.52, the real link: each server geocoded the same hotel on its own — coordinates 20–40 m
 * apart, "Washington" against "Washington, D.C.", a country code against none — and every one of
 * those was a lodgingStay conflict.
 */
const house = (over: Record<string, unknown> = {}) => ({
  name: "Hotel Washington",
  lat: 38.89756,
  lon: -77.03266,
  city: "Washington",
  country: "United States",
  isoCountryCode: null,
  catalogueChainId: null,
  ...over,
});
// ~30 m north-east of `house()`.
const geocodedThere = house({
  lat: 38.89775,
  lon: -77.03245,
  city: "Washington, D.C.",
  isoCountryCode: "US",
});

describe("the same house geocoded on two servers", () => {
  it("is the same house: metres apart, a qualified city, a code against none", () => {
    expect(sameHouse(house(), geocodedThere)).toBe(true);
    expect(equivalentFact("lodgingStay", "lodging", house(), geocodedThere)).toBe(true);
  });

  it("is no link conflict", () => {
    expect(conflictsOf("lodgingStay", { lodging: house() }, { lodging: geocodedThere })).toEqual(
      []
    );
  });

  it("is still a different house over 100 m away, under another name, or in another city", () => {
    expect(sameHouse(house(), house({ lat: 38.9 }))).toBe(false);
    expect(sameHouse(house(), house({ name: "Hotel Lafayette" }))).toBe(false);
    expect(sameHouse(house(), house({ city: "Baltimore" }))).toBe(false);
    expect(
      conflictsOf("lodgingStay", { lodging: house() }, { lodging: house({ lat: 38.9 }) })
    ).toEqual(["lodging"]);
  });

  it("absent against present takes the present value and keeps its own coordinates", () => {
    expect(filledHouse(house(), geocodedThere)).toMatchObject({
      lat: 38.89756,
      city: "Washington",
      isoCountryCode: "US",
    });
  });

  it("applies only to the house: another fact is compared as before", () => {
    expect(equivalentFact("flight", "lodging", house(), geocodedThere)).toBe(false);
  });

  it("a date is no house: filling leaves it as it is instead of turning it into {} (catch-up wrote {} as a departure time)", () => {
    const at = new Date("2030-06-01T08:00:00.000Z");
    expect(filledHouse(at, new Date("2030-06-01T08:30:00.000Z"))).toBe(at);
  });
});
