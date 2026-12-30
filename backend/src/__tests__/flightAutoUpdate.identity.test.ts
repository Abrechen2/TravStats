import { prisma } from "../db";
import type { Flight } from "../prisma";
import { checkAndUpdateFlightsForUser } from "../services/flightAutoUpdate";
import { lookupFlightDetails, type FlightLookupResult } from "../services/flightLookup";
import { liveFlightPosition } from "../services/flightLookup/livePosition";
import { lookupAdsbV2 } from "../services/flightLookup/adsbV2";
import { applyPendingUpdate } from "../services/pendingUpdateService";
import { updatePendingUpdateSchema } from "../schemas/pendingUpdate";

jest.mock("../services/flightLookup", () => ({ lookupFlightDetails: jest.fn() }));
jest.mock("../services/flightLookup/adsbV2", () => ({
  resolveAdsbEndpoints: async () => [{ provider: "adsblol" }],
  lookupAdsbV2: jest.fn(async () => ({ status: "no_match" })),
}));
jest.mock("../services/notifications/dispatcher", () => ({
  notifyFlightChanged: jest.fn(async () => undefined),
}));

// Both instants are on the 12th at HND, on opposite sides of UTC midnight.
const now = new Date("2027-01-11T23:45:00Z");
const dep = new Date("2027-01-12T00:15:00Z");
const report: FlightLookupResult = {
  source: "aeroapi",
  departureTime: dep.toISOString(),
  departure: { iata: "HND" },
  arrival: { iata: "FRA" },
  aircraftRegistration: " d-abcd ",
  callsign: " dlh7xy ",
};

describe("pre-departure aircraft identity (forgejo#456)", () => {
  let userId: string;
  let flight: Flight;
  const read = () => prisma.flight.findUniqueOrThrow({ where: { id: flight.id } });
  const check = async (result: FlightLookupResult = report) => {
    jest.mocked(lookupFlightDetails).mockResolvedValue(result);
    await checkAndUpdateFlightsForUser(userId);
  };
  const queries = async () => {
    await liveFlightPosition(await read(), userId, now);
    return jest.mocked(lookupAdsbV2).mock.calls.map(([, query]) => query.value);
  };

  beforeAll(async () => {
    userId = (
      await prisma.user.create({
        data: { username: "flightidentity456", passwordHash: "testhash" },
      })
    ).id;
  });
  beforeEach(async () => {
    jest.clearAllMocks();
    jest.useFakeTimers({
      now,
      doNotFake: [
        "nextTick",
        "setImmediate",
        "clearImmediate",
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "queueMicrotask",
        "performance",
        "hrtime",
      ],
    });
    await prisma.userSettings.create({
      data: { userId, data: {}, autoUpdateEnabled: true, autoUpdateRequireApproval: false },
    });
    flight = await prisma.flight.create({
      data: {
        userId,
        flightNumber: "LH100",
        depIata: "HND",
        arrIata: "FRA",
        depLat: 35.55,
        depLon: 139.78,
        arrLat: 50,
        arrLon: 8,
        departureTime: dep,
        arrivalTime: new Date("2027-01-12T12:15:00Z"),
        depTimezone: "Asia/Tokyo",
        status: "scheduled",
        nextApiCheckAt: now,
      },
    });
  });
  afterEach(async () => {
    jest.useRealTimers();
    await prisma.flight.deleteMany({ where: { userId } });
    await prisma.userSettings.deleteMany({ where: { userId } });
  });
  afterAll(async () => {
    await prisma.user.delete({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("uses the scheduled lookup once and fills both gaps on the local departure day", async () => {
    await check();
    expect(lookupFlightDetails).toHaveBeenCalledTimes(1);
    expect(jest.mocked(lookupFlightDetails).mock.calls[0][1]).toBe("2027-01-12");
    expect(await read()).toMatchObject({ aircraftRegistration: "D-ABCD", callsign: "DLH7XY" });
  });

  it("tracks a replacement without overwriting the log or querying the previous aircraft", async () => {
    await check();
    await prisma.flight.update({
      where: { id: flight.id },
      data: { nextApiCheckAt: now, aircraftModeS: "abc123" },
    });
    await check({ ...report, aircraftRegistration: "D-EFGH", callsign: "DLH8Z" });
    expect(await queries()).toEqual(["D-EFGH", "DLH8Z", "DLH100"]);
    expect(await read()).toMatchObject({
      aircraftRegistration: "D-ABCD",
      callsign: "DLH7XY",
      aircraftModeS: "abc123",
    });
  });

  it("keeps the replacement when a later report only supplies a callsign", async () => {
    await prisma.flight.update({
      where: { id: flight.id },
      data: { aircraftRegistration: "D-OLD", aircraftModeS: "abc123", callsign: "DLH2A" },
    });
    await check();
    await prisma.flight.update({ where: { id: flight.id }, data: { nextApiCheckAt: now } });
    await check({ ...report, aircraftRegistration: undefined });
    expect(await queries()).toEqual(["D-ABCD", "DLH7XY", "DLH100"]);
  });

  it("leaves disabled accounts alone", async () => {
    await prisma.userSettings.update({ where: { userId }, data: { autoUpdateEnabled: false } });
    await check();
    expect(lookupFlightDetails).not.toHaveBeenCalled();
    expect(await queries()).toEqual(["DLH100"]);
  });

  it("makes the live fix possible during review and respects a concurrent manual edit", async () => {
    await prisma.userSettings.update({
      where: { userId },
      data: { autoUpdateRequireApproval: true },
    });
    await check();
    expect(await read()).toMatchObject({ aircraftRegistration: null, callsign: null });
    expect(await queries()).toEqual(["D-ABCD", "DLH7XY", "DLH100"]);
    const pending = await prisma.pendingFlightUpdate.findFirstOrThrow({
      where: { flightId: flight.id },
    });
    expect(updatePendingUpdateSchema.safeParse({ editedData: pending.proposedData }).success).toBe(
      true
    );
    await prisma.flight.update({ where: { id: flight.id }, data: { callsign: "DLH1A" } });
    await applyPendingUpdate(pending.id, userId);
    expect(await read()).toMatchObject({ aircraftRegistration: "D-ABCD", callsign: "DLH1A" });
    jest.mocked(lookupAdsbV2).mockClear();
    expect(await queries()).toEqual(["D-ABCD", "DLH1A", "DLH100"]);
  });

  it("fills just a missing callsign and does not change the spelling of an existing tail", async () => {
    await prisma.flight.update({
      where: { id: flight.id },
      data: { aircraftRegistration: "D-ABCD", callsign: "  " },
    });
    await check();
    expect(await read()).toMatchObject({ aircraftRegistration: "D-ABCD", callsign: "DLH7XY" });
  });

  it.each([
    ["tomorrow locally", "2027-01-11T14:55:00Z", {}],
    ["already departed", "2027-01-12T00:16:00Z", {}],
    ["cancelled", now, { statusOverride: "cancelled" }],
    ["actual takeoff", now, { actualDeparture: now.toISOString() }],
    ["wrong rotation", now, { departureTime: "2027-01-13T00:15:00Z" }],
    ["wrong leg", now, { departure: { iata: "KIX" } }],
    ["no identity", now, { callsign: " ", aircraftRegistration: "" }],
  ] as const)("does not enrich a flight with %s", async (_reason, instant, extra) => {
    const at = new Date(instant);
    jest.setSystemTime(at);
    await prisma.flight.update({ where: { id: flight.id }, data: { nextApiCheckAt: at } });
    await check({ ...report, ...extra });
    expect(await read()).toMatchObject({ aircraftRegistration: null, callsign: null });
  });
});
