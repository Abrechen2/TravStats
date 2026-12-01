import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({ reverse: vi.fn(), places: vi.fn() }));
vi.mock("../../../../lib/api/geo", () => ({ reversePlaces: mocks.reverse }));
vi.mock("../../../../lib/api/travplan", () => ({ travplanApi: { places: mocks.places } }));

import { namedPlace, nearbyPlaces, resolvePlace } from "../nearbyPlaces";

const cefalu = { name: "Cefalù", lat: 38.04, lon: 14.02, country: "IT", zone: null, ref: null };

describe("nearbyPlaces", () => {
  beforeEach(() => vi.clearAllMocks());

  it("turns the geocoder's hits into plan places", async () => {
    mocks.reverse.mockResolvedValue({
      degraded: false,
      results: [
        { name: "Cefalù", lat: 38.04, lon: 14.02, countryCode: "it", externalRef: "osm:N/1" },
      ],
    });
    expect(await nearbyPlaces(38, 14, "de")).toEqual({
      degraded: false,
      places: [{ ...cefalu, ref: { kind: "geo", id: "osm:N/1" } }],
    });
    // A marker dropped at country zoom lands kilometres off: the widest look the server allows.
    expect(mocks.reverse).toHaveBeenCalledWith(38, 14, "de", { limit: 20, radiusKm: 5 });
  });

  it("offers the towns around, not the churches in them", async () => {
    mocks.reverse.mockResolvedValue({
      degraded: false,
      results: [
        { name: "Chiesa del Salvatore", type: "house", city: "Cefalù", lat: 38.04, lon: 14.02 },
        { name: "Piazza Duomo", type: "street", city: "Cefalù", lat: 38.04, lon: 14.02 },
        { name: "Lascari", type: "village", lat: 38.0, lon: 13.94, countryCode: "it" },
      ],
    });
    expect((await nearbyPlaces(38, 14, "de")).places.map((p) => p.name)).toEqual([
      "Cefalù",
      "Lascari",
    ]);
  });

  it("passes on that the lookup did not happen", async () => {
    mocks.reverse.mockResolvedValue({ degraded: true, results: [] });
    expect((await nearbyPlaces(38, 14, "de")).degraded).toBe(true);
  });
});

describe("resolvePlace", () => {
  const hit = (lat: number, zone: string) => ({
    source: "geocoder",
    visits: null,
    place: { ...cefalu, lat, zone },
  });

  it("takes the time zone of the same place in the plan's search", async () => {
    mocks.places.mockResolvedValue({ places: [hit(38.05, "Europe/Rome")], unavailable: [] });
    expect((await resolvePlace(cefalu, "de")).zone).toBe("Europe/Rome");
  });

  it("ignores a namesake far away", async () => {
    mocks.places.mockResolvedValue({ places: [hit(45, "Europe/Rome")], unavailable: [] });
    expect((await resolvePlace(cefalu, "de")).zone).toBeNull();
  });

  it("keeps the place when the search fails", async () => {
    mocks.places.mockRejectedValue(new Error("down"));
    expect(await resolvePlace(cefalu, "de")).toEqual(cefalu);
  });
});

describe("namedPlace", () => {
  it("takes the search's first hit for the name a booking gives", async () => {
    mocks.places.mockResolvedValue({
      places: [{ source: "geocoder", visits: null, place: cefalu }],
      unavailable: [],
    });
    expect(await namedPlace(" Cefalù ", "de")).toEqual(cefalu);
    expect(mocks.places).toHaveBeenCalledWith("Cefalù", "de");
  });

  it("knows nothing for an empty name and asks nobody", async () => {
    mocks.places.mockClear();
    expect(await namedPlace("  ", "de")).toBeNull();
    expect(mocks.places).not.toHaveBeenCalled();
  });

  it("lets a failing search fail", async () => {
    mocks.places.mockRejectedValue(new Error("down"));
    await expect(namedPlace("Cefalù", "de")).rejects.toThrow("down");
  });
});
