import { describe, expect, it } from "@jest/globals";

import { SHARE_ENTITIES } from "../../shareTypes";
import { ENTRY_START_FACT, entryDayOf } from "../entryDay";

describe("entryDayOf — the day a pending create lands on (forgejo#469)", () => {
  it("decides every share type (a new one must choose)", () => {
    expect(Object.keys(ENTRY_START_FACT).sort()).toEqual([...SHARE_ENTITIES].sort());
  });

  it("a document issued early gives no day", () => {
    expect(entryDayOf("document", { issuedOn: new Date("2026-01-05T00:00:00Z") })).toBeNull();
  });

  it.each<Parameters<typeof entryDayOf>>([
    ["flight", { departureTime: new Date("2026-03-04T08:00:00Z"), arrivalTime: "2026-03-05" }],
    ["rail", { departureTime: "2026-03-04T08:00:00.000Z" }],
    ["bus", { departureTime: "2026-03-04T08:00:00.000Z" }],
    ["ferry", { departureTime: "2026-03-04T08:00:00.000Z" }],
    ["rental", { pickupTime: "2026-03-04T08:00:00.000Z", returnTime: "2026-03-09" }],
    ["cruise", { startDate: "2026-03-04", endDate: "2026-03-14" }],
    ["lodgingStay", { checkIn: "2026-03-04", checkOut: "2026-03-09" }],
    ["placeVisit", { visitedAt: "2026-03-04T10:00:00.000Z" }],
    ["tour", { tourDate: "2026-03-04" }],
    ["stop", { startDate: "2026-03-04", endDate: "2026-03-06" }],
  ])("%s gives its own start day, not a later fact", (entity, facts) => {
    expect(entryDayOf(entity, facts)).toBe("2026-03-04");
  });

  it("is null for a roadtrip and for a fact that is no date", () => {
    expect(entryDayOf("roadtrip", { name: "x" })).toBeNull();
    expect(entryDayOf("flight", { departureTime: "soon" })).toBeNull();
  });
});
