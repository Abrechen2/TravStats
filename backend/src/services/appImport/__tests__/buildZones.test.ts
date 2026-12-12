import { buildFlightRows } from "../build";
import type { FlightRecord } from "../types";

// An airport the zone resolver cannot place: no catalogue zone, off the globe.
jest.mock("../../airportLookup", () => ({
  findOrCreateAirport: jest.fn(async (iata: string) =>
    iata === "XXX"
      ? { iata: "XXX", timezone: null, lat: 95, lon: 0 }
      : { iata, timezone: "Europe/Berlin", lat: 52.5, lon: 13.4 }
  ),
}));

const rec = (over: Partial<FlightRecord>): FlightRecord => ({
  row: 2,
  label: "LH1",
  flightNumber: "LH1",
  depIata: "BER",
  arrIata: "FRA",
  depLocal: "2026-05-01T10:00",
  arrLocal: "2026-05-01T11:00",
  ...over,
});

describe("app import flights never read a clock in an unknown zone as UTC (rc.10)", () => {
  it("rejects a flight whose airport has no zone, with a reason of its own", async () => {
    const built = await buildFlightRows([rec({ arrIata: "XXX" })]);
    expect(built.rows).toHaveLength(0);
    expect(built.rejects).toEqual([expect.objectContaining({ reason: "airport_zone_unknown" })]);
  });

  it("still converts a flight whose airports have zones", async () => {
    const built = await buildFlightRows([rec({})]);
    expect(built.rows[0].departureTime).toBe("2026-05-01T08:00:00.000Z");
  });
});
