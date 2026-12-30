import { prisma } from "../../db";
import * as router from "../../services/schematicRouter";
import { backfill } from "../backfillCruiseLegs";
import {
  ORCHESTRATOR_VERSION,
  recomputeLegsForCruise,
} from "../../services/cruiseDistance/cruiseLegService";
import { seaRouteCalculator } from "../../services/cruiseDistance/seaRouteCalculator";
import { buildCruiseGeometry, CRUISE_GEOMETRY_INCLUDE } from "../../services/cruise/cruiseGeometry";
import { polylineDistanceKm } from "../../services/cruiseDistance/polylineDistance";

describe("versioned coastal distance refresh (forgejo#463)", () => {
  let cruiseId: string, userId: string;
  const rows = () =>
    prisma.cruiseLeg.findMany({ where: { cruiseId }, orderBy: { ordinal: "asc" } });
  beforeAll(async () => {
    const [from, mid, to] = await Promise.all(
      ["GRJTR", "GRJMK", "GRJNX"].map((unlocode) =>
        prisma.port.findFirstOrThrow({ where: { unlocode } })
      )
    );
    const user = await prisma.user.create({
      data: { username: "test-cruise-refresh", passwordHash: "disabled" },
    });
    userId = user.id;
    const c = await prisma.cruise.create({
      data: {
        userId,
        startDate: new Date("2026-03-01"),
        endDate: new Date("2026-03-04"),
        departurePortId: from.id,
        arrivalPortId: to.id,
        stops: { create: [{ portId: mid.id, dayNumber: 2, isAtSea: false }] },
      },
    });
    cruiseId = c.id;
    await prisma.cruiseLegRoute.create({
      data: {
        cruiseId,
        fromKind: "port",
        fromRef: String(mid.id),
        toKind: "port",
        toRef: String(to.id),
        waypoints: [
          [25.33, 37.45],
          [25, 37.3],
          [25.3756, 37.1056],
        ],
      },
    });
    await recomputeLegsForCruise(cruiseId);
  });
  beforeEach(async () => {
    await prisma.cruiseLeg.updateMany({ where: { cruiseId }, data: { routerVersion: "1.3.0" } });
    await prisma.cruiseLeg.updateMany({
      where: { cruiseId, ordinal: 0 },
      data: { distanceKm: 9999 },
    });
    jest.spyOn(seaRouteCalculator, "accepts").mockReturnValue(true);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });
  afterAll(async () => {
    await prisma.user.delete({ where: { id: userId } });
    await prisma.$disconnect();
  });
  it("measures the checked web line once and preserves the manual leg", async () => {
    const old = await rows();

    await backfill(false);
    expect(await rows()).toEqual(old);
    expect((await backfill(true)).failed).toBe(0);
    const fresh = await rows();
    const { collection } = await buildCruiseGeometry(
      await prisma.cruise.findUniqueOrThrow({
        where: { id: cruiseId },
        include: CRUISE_GEOMETRY_INCLUDE,
      })
    );
    const [feature] = collection.features;
    expect(feature.properties.geometrySource).toBe("sea_route");
    expect(feature.properties.protectedPrefixCount).toBe(feature.geometry.coordinates.length);
    expect(fresh[0].method).toBe("eurostat");
    expect(fresh[0].distanceKm).toBeCloseTo(polylineDistanceKm(feature.geometry.coordinates), 4);
    expect(fresh[1].distanceKm).toBe(old[1].distanceKm);
    expect(fresh[1].method).toBe("manual_polyline");
    expect(fresh.every((row) => row.routerVersion === ORCHESTRATOR_VERSION)).toBe(true);
    await backfill(true);
    expect(await rows()).toEqual(fresh);
  }, 30000);
  it("retains a stored sea measurement when routing declines, including on ordinary edits", async () => {
    await prisma.cruiseLeg.updateMany({
      where: { cruiseId, ordinal: 0 },
      data: { method: "eurostat", distanceKm: 1019, confidence: "high", notes: "maritime_graph" },
    });
    const [old] = await rows();
    const route = jest.spyOn(router, "computeSchematicRoute").mockResolvedValue({
      waypoints: [
        [25.43, 36.42],
        [25.33, 37.45],
      ],
      method: "direct",
      routed: false,
      protectedPrefixCount: 0,
      protectedSuffixCount: 0,
    });
    const expected = {
      distanceKm: old.distanceKm,
      method: old.method,
      confidence: old.confidence,
      notes: old.notes,
      routerVersion: old.routerVersion,
      computedAt: old.computedAt,
    };
    expect((await backfill(true)).failed).toBe(0);
    expect(route).toHaveBeenCalled();
    expect((await rows())[0]).toMatchObject(expected);
    route.mockResolvedValue({
      waypoints: [
        [25.43, 36.42],
        [25.33, 37.45],
      ],
      method: "short_hop",
      routed: true,
      approximate: true,
      protectedPrefixCount: 0,
      protectedSuffixCount: 0,
    });
    await recomputeLegsForCruise(cruiseId);
    expect((await rows())[0]).toMatchObject(expected);
    // A previous row at this ordinal for another direction must not leak in.
    await prisma.cruiseLeg.updateMany({
      where: { cruiseId, ordinal: 0 },
      data: { fromPortId: old.toPortId, toPortId: old.fromPortId },
    });
    await recomputeLegsForCruise(cruiseId);
    expect((await rows())[0].method).toBe("haversine");
  });
  it("keeps the previous rows on calculator failure, allowing a retry", async () => {
    const old = await rows();
    jest.spyOn(seaRouteCalculator, "compute").mockRejectedValue(new Error("missing coastline"));
    jest.spyOn(console, "error").mockImplementation(() => {});
    expect((await backfill(true)).failed).toBeGreaterThan(0);
    expect(await rows()).toEqual(old);
  });
  it("rolls back the delete if the replacement rows cannot be inserted", async () => {
    const old = await rows();
    const compute = seaRouteCalculator.compute.bind(seaRouteCalculator);
    jest.spyOn(seaRouteCalculator, "compute").mockImplementation(async (a, b) => {
      const result = await compute(a, b);
      return result && { ...result, distanceKm: null as unknown as number };
    });
    jest.spyOn(console, "error").mockImplementation(() => {});
    expect((await backfill(true)).failed).toBeGreaterThan(0);
    expect(await rows()).toEqual(old);
  });
});
