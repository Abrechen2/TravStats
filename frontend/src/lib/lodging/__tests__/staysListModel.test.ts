import { describe, it, expect } from "vitest";
import { DEFAULT_STAYS_QUERY, selectStays, stayBasePrice } from "../staysListModel";
import type { LodgingStay } from "../../../types/lodging";

const mk = (id: string, over: Partial<LodgingStay>): LodgingStay =>
  ({
    id,
    checkIn: "2025-01-10T00:00:00.000Z",
    checkOut: "2025-01-11T00:00:00.000Z",
    datePrecision: "DAY",
    nights: null,
    status: "completed",
    currency: "EUR",
    totalPrice: null,
    totalPriceBase: null,
    ratingOverall: null,
    tripId: null,
    roomCategory: null,
    roomNumber: null,
    bookingReference: null,
    purpose: null,
    ...over,
  }) as unknown as LodgingStay;

const ctx = { tripNameById: { t1: "Dienstreise Schweden" }, baseCurrency: "EUR" };
const stays = [
  mk("a", {
    checkIn: "2024-03-01T00:00:00.000Z",
    checkOut: "2024-03-02T00:00:00.000Z",
    totalPrice: 100,
    ratingOverall: 3,
    roomCategory: "Standard",
  }),
  mk("b", {
    checkIn: "2025-05-01T00:00:00.000Z",
    checkOut: "2025-05-04T00:00:00.000Z",
    totalPrice: 300,
    ratingOverall: 5,
    tripId: "t1",
    purpose: "business",
    status: "scheduled",
  }),
  mk("c", {
    checkIn: "2026-02-01T00:00:00.000Z",
    checkOut: "2026-02-03T00:00:00.000Z",
    currency: "CHF",
    totalPrice: 200,
    totalPriceBase: 210,
    bookingReference: "QRGPDWNL",
  }),
];
const ids = (q: Partial<typeof DEFAULT_STAYS_QUERY>) =>
  selectStays(stays, { ...DEFAULT_STAYS_QUERY, ...q }, ctx).map((s) => s.id);

describe("selectStays", () => {
  it("sorts newest first by default and reverses on request", () => {
    expect(ids({})).toEqual(["c", "b", "a"]);
    expect(ids({ ascending: true })).toEqual(["a", "b", "c"]);
  });
  it("sorts by nights, price and rating, the stays without the figure last", () => {
    expect(ids({ sort: "nights" })).toEqual(["b", "c", "a"]);
    expect(ids({ sort: "price" })).toEqual(["b", "c", "a"]);
    expect(ids({ sort: "rating" })).toEqual(["b", "a", "c"]);
    expect(ids({ sort: "rating", ascending: true })).toEqual(["a", "b", "c"]);
  });
  it("searches trip name, room and booking number", () => {
    expect(ids({ search: "schweden" })).toEqual(["b"]);
    expect(ids({ search: "stand" })).toEqual(["a"]);
    expect(ids({ search: "qrgp" })).toEqual(["c"]);
    expect(ids({ search: "nothing" })).toEqual([]);
  });
  it("filters by year, status and purpose", () => {
    expect(ids({ year: "2025" })).toEqual(["b"]);
    expect(ids({ status: "scheduled" })).toEqual(["b"]);
    expect(ids({ purpose: "business" })).toEqual(["b"]);
    expect(ids({ purpose: "unknown" })).toEqual(["c", "a"]);
  });
  it("prices a foreign stay by its stored snapshot, never guessing one", () => {
    expect(stayBasePrice(stays[2], "EUR")).toBe(210);
    expect(stayBasePrice(mk("x", { currency: "USD", totalPrice: 50 }), "EUR")).toBeNull();
  });
});
