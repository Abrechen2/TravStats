import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { railCreationLimiter } from "../../middleware/rateLimit";
import { updateInstanceSettings } from "../../services/instanceSettingsService";
import { __clearRailHttpCache } from "../../services/rail/lookup/railHttp";
import { railRouteCache } from "../../services/rail/railRouteCache";
import {
  BERLIN,
  FRANKFURT,
  FULDA,
  tracedLine,
} from "../../services/rail/lookup/__tests__/railFetchMock";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";

/**
 * forgejo#449: hidden via-stops steer the routed line and nothing else. They
 * reach the router as ordered waypoints, come back on the detail only, change
 * the line only when they change, and a router that cannot pass through them
 * draws the plain route and says so.
 */

const ORR = "http://orr.lan:8989";
const VIA = { lat: 50.554913, lon: 9.684386, name: "Fulda" };
const station = (s: { name: string; lat: number; lon: number }) => ({ ...s, country: "DE" });

/** An answer that honours every requested waypoint. */
const answerFor = (body: Record<string, unknown>) => {
  const wanted = body.points as Array<[number, number]>;
  const stops = wanted.map(([lon, lat]) => ({ lat, lon }));
  const line = tracedLine(stops);
  return {
    paths: [
      {
        snapped_waypoints: { coordinates: wanted },
        details: { railway_class: [[0, line.length - 1, "rail"]] },
        distance: 1000,
        points: { type: "LineString", coordinates: line },
      },
    ],
  };
};
const NO_ROUTE = { status: 400, body: { message: "Connection between locations not found" } };

describe("Hidden via-stops on a rail ride (forgejo#449)", () => {
  let cookie: string;
  let userId: string;
  let requests: Array<Record<string, unknown>>;

  const router = (reply: (body: Record<string, unknown>) => { status?: number; body: unknown }) => {
    requests = [];
    jest.spyOn(global, "fetch").mockImplementation(async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push(body);
      const r = reply(body);
      return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
    });
  };
  const honest = () => router((b) => ({ body: answerFor(b) }));
  const ride = (extra: Record<string, unknown> = {}) => ({
    trainCategory: "ICE",
    trainNumber: "1",
    departureStation: station(FRANKFURT),
    arrivalStation: station(BERLIN),
    departureLocal: "2026-09-26T06:15",
    arrivalLocal: "2026-09-26T10:43",
    ...extra,
  });
  const create = (body: Record<string, unknown>) =>
    request(app).post("/api/v1/rail").set("Cookie", cookie).send(body);
  const patch = (id: string, body: Record<string, unknown>) =>
    request(app).patch(`/api/v1/rail/${id}`).set("Cookie", cookie).send(body);

  beforeAll(async () => {
    await prisma.user.deleteMany({ where: { username: "railvia" } });
    const user = await prisma.user.create({
      data: { username: "railvia", passwordHash: await hashPassword("password123") },
    });
    userId = user.id;
    cookie = `auth_token=${generateToken(user.id)}`;
  });

  beforeEach(async () => {
    __clearRailHttpCache();
    jest.spyOn(railRouteCache, "get").mockResolvedValue(null);
    jest.spyOn(railRouteCache, "put").mockResolvedValue(undefined);
    await updateInstanceSettings({
      railTransitousEnabled: true,
      railDbRestEnabled: true,
      railRoutingUrl: ORR,
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await prisma.railJourney.deleteMany({ where: { userId } });
    await railCreationLimiter.resetKey(`user:${userId}`);
  });

  afterAll(async () => {
    await updateInstanceSettings({ railRoutingUrl: null });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("sends the via-stops to the router as ordered waypoints between the stations", async () => {
    honest();
    const res = await create(ride({ viaStops: [VIA] }));
    expect(res.status).toBe(201);
    expect(requests[0].points).toEqual([
      [FRANKFURT.lon, FRANKFURT.lat],
      [VIA.lon, VIA.lat],
      [BERLIN.lon, BERLIN.lat],
    ]);
    expect(res.body.data.geometrySource).toBe("openrailrouting");
    expect(res.body.meta.geometry.fallback).toBeNull();
  });

  it("returns viaStops on the detail but not on the logbook list", async () => {
    honest();
    const { id } = (await create(ride({ viaStops: [VIA] }))).body.data;
    const detail = await request(app).get(`/api/v1/rail/${id}`).set("Cookie", cookie);
    expect(detail.body.data.viaStops).toEqual([VIA]);
    const list = await request(app).get("/api/v1/rail").set("Cookie", cookie);
    const row = list.body.data.find((r: { id: string }) => r.id === id);
    expect(row).toBeDefined();
    expect(row).not.toHaveProperty("viaStops");
  });

  it("refuses more than ten via-stops and out-of-range coordinates at the boundary", async () => {
    honest();
    const many = Array.from({ length: 11 }, (_, i) => ({ lat: 50 + i / 100, lon: 9 }));
    expect((await create(ride({ viaStops: many }))).status).toBe(400);
    expect((await create(ride({ viaStops: [{ lat: 91, lon: 9 }] }))).status).toBe(400);
    expect((await create(ride({ viaStops: [{ lat: 50, lon: 181 }] }))).status).toBe(400);
    expect((await create(ride({ viaStops: [{ lon: 9 }] }))).status).toBe(400);
  });

  it("draws the plain route and says so when the router finds no way through the via-stops", async () => {
    router((b) => ((b.points as unknown[]).length > 2 ? NO_ROUTE : { body: answerFor(b) }));
    const res = await create(ride({ viaStops: [VIA] }));
    expect(res.status).toBe(201);
    expect(res.body.data.geometrySource).toBe("openrailrouting");
    expect(res.body.meta.geometry.fallback).toBe("railRoutingViaIgnored");
    expect(res.body.data.viaStops).toEqual([VIA]);
  });

  it("does not route again on a save that leaves the via-stops and stations alone", async () => {
    honest();
    const { id } = (await create(ride({ viaStops: [VIA] }))).body.data;
    requests.length = 0;
    const res = await patch(id, { notes: "seat 12", viaStops: [VIA] });
    expect(res.status).toBe(200);
    expect(requests).toHaveLength(0);
    expect(res.body.meta.geometry.outcome).toBe("unchanged");
  });

  it("routes again when the via-stops change, and again when they are removed", async () => {
    honest();
    const { id } = (await create(ride())).body.data;
    requests.length = 0;
    const added = await patch(id, { viaStops: [VIA] });
    expect(requests).toHaveLength(1);
    expect(requests[0].points).toHaveLength(3);
    expect(added.body.meta.geometry.outcome).toBe("routed");
    requests.length = 0;
    const cleared = await patch(id, { viaStops: null });
    expect(requests).toHaveLength(1);
    expect(requests[0].points).toHaveLength(2);
    expect(cleared.body.data.viaStops).toBeNull();
  });

  it("keeps the stored line when re-routing after a via-stop change fails", async () => {
    honest();
    const created = (await create(ride({ viaStops: [VIA] }))).body.data;
    router(() => ({ status: 503, body: { message: "down" } }));
    const res = await patch(created.id, { viaStops: [{ lat: FULDA.lat + 0.1, lon: FULDA.lon }] });
    expect(res.status).toBe(200);
    expect(res.body.meta.geometry.outcome).toBe("kept");
    expect(res.body.meta.geometry.fallback).toBe("railRoutingUnavailable");
    const stored = await prisma.railJourney.findUniqueOrThrow({ where: { id: created.id } });
    expect(stored.geometry).toEqual(created.geometry);
  });

  it("leaves the stored via-stops alone when a patch does not mention them", async () => {
    honest();
    const { id } = (await create(ride({ viaStops: [VIA] }))).body.data;
    await patch(id, { notes: "x" });
    const stored = await prisma.railJourney.findUniqueOrThrow({ where: { id } });
    expect(stored.viaStops).toEqual([VIA]);
  });
});
