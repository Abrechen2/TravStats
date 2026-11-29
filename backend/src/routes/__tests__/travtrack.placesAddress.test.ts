import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { travTrackSwitches } from "../../services/travtrack/__tests__/switches";
import { makeUser, wipeTravTrack } from "../../services/travtrack/__tests__/fixtures";
import { generateToken } from "../../utils/jwt";

/**
 * Fixed places by ADDRESS (spec 2026-11-29-time-at-places, P1): the geocode
 * endpoint's four answers, and the new fields on a stored place — additive, so
 * a body without them still works.
 */

const searchPlacesDetailed = jest.fn();
jest.mock("../../services/geo/photon", () => ({
  ...jest.requireActual("../../services/geo/photon"),
  searchPlacesDetailed: (...args: unknown[]) => searchPlacesDetailed(...args),
}));

const PREFIX = "travtrack-places-address-";
const hit = (name: string, lat: number, lon: number, extra: object = {}) => ({
  name,
  address: "Friedrichstraße 1",
  city: "Berlin",
  country: "Deutschland",
  lat,
  lon,
  externalRef: `osm:node/${Math.round(lat * 1000)}`,
  ...extra,
});

describe("TravTrack — fixed places by address", () => {
  const switches = travTrackSwitches();
  let userId: string;
  let cookie: string;
  const call = (method: "get" | "post" | "put", path: string) =>
    request(app)[method](`/api/v1/travtrack${path}`).set("Cookie", cookie);

  beforeAll(async () => {
    userId = await makeUser(`${PREFIX}a`);
    cookie = `auth_token=${generateToken(userId)}`;
  });
  beforeEach(async () => {
    await switches.set({ beta: true, config: true });
    await wipeTravTrack([userId]);
    await prisma.travTrackFixedPlace.deleteMany({ where: { userId } });
    searchPlacesDetailed.mockReset();
  });
  afterAll(async () => {
    await switches.restore();
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
    await prisma.$disconnect();
  });

  describe("POST /places/geocode", () => {
    it("one hit is single, with the zone resolved from its coordinates", async () => {
      searchPlacesDetailed.mockResolvedValue({
        results: [hit("Büro", 52.52, 13.39)],
        degraded: false,
      });
      const res = await call("post", "/places/geocode")
        .send({ q: "Friedrichstraße 1, Berlin" })
        .expect(200);
      expect(res.body.status).toBe("single");
      expect(res.body.candidates).toEqual([
        {
          address: "Büro, Friedrichstraße 1, Berlin, Deutschland",
          lat: 52.52,
          lon: 13.39,
          zone: "Europe/Berlin",
          externalRef: "osm:node/52520",
        },
      ]);
    });

    it("hits in one building are still single", async () => {
      searchPlacesDetailed.mockResolvedValue({
        results: [hit("A", 52.52, 13.39), hit("B", 52.5203, 13.39)],
        degraded: false,
      });
      const res = await call("post", "/places/geocode")
        .send({ q: "Friedrichstraße 1" })
        .expect(200);
      expect(res.body.status).toBe("single");
      expect(res.body.candidates).toHaveLength(1);
    });

    it("hits far apart are ambiguous and every one is offered", async () => {
      searchPlacesDetailed.mockResolvedValue({
        results: [hit("Berlin", 52.52, 13.39), hit("Hamburg", 53.55, 9.99, { city: "Hamburg" })],
        degraded: false,
      });
      const res = await call("post", "/places/geocode").send({ q: "Hauptstraße 1" }).expect(200);
      expect(res.body.status).toBe("ambiguous");
      expect(res.body.candidates.map((c: { zone: string }) => c.zone)).toEqual([
        "Europe/Berlin",
        "Europe/Berlin",
      ]);
      expect(res.body.candidates).toHaveLength(2);
    });

    it("no hit is none", async () => {
      searchPlacesDetailed.mockResolvedValue({ results: [], degraded: false });
      const res = await call("post", "/places/geocode").send({ q: "xyzzy street" }).expect(200);
      expect(res.body).toEqual({ status: "none", candidates: [] });
    });

    it("a failed geocoder is unavailable, never 'nothing found'", async () => {
      searchPlacesDetailed.mockResolvedValue({ results: [], degraded: true });
      const res = await call("post", "/places/geocode")
        .send({ q: "Friedrichstraße 1" })
        .expect(200);
      expect(res.body).toEqual({ status: "unavailable", candidates: [] });
    });

    it("refuses a too short query", async () => {
      await call("post", "/places/geocode").send({ q: "ab" }).expect(400);
    });
  });

  describe("stored fields", () => {
    const body = {
      name: "Kunde Müller",
      category: "customer",
      address: "Friedrichstraße 1, Berlin",
      externalRef: "osm:node/1",
      lat: 52.52,
      lon: 13.39,
      validFrom: "2026-01-01",
      validUntil: "2026-12-31",
    };

    it("a place by category alone travels as kind custom, keeps its address and gets 75 m and its zone", async () => {
      const res = await call("post", "/places").send(body).expect(201);
      expect(res.body).toMatchObject({
        kind: "custom",
        category: "customer",
        address: "Friedrichstraße 1, Berlin",
        externalRef: "osm:node/1",
        radiusM: 75,
        zone: "Europe/Berlin",
        validFrom: "2026-01-01",
        validUntil: "2026-12-31",
      });
    });

    it("office travels as kind work, so an installed Companion sees its old kind", async () => {
      const res = await call("post", "/places")
        .send({ ...body, category: "office" })
        .expect(201);
      expect(res.body.kind).toBe("work");
    });

    it("an old body with only kind still works and reads its category from it", async () => {
      const res = await call("post", "/places")
        .send({ name: "Werk", kind: "work", lat: 52.5, lon: 13.4, radiusM: 150, window: null })
        .expect(201);
      expect(res.body).toMatchObject({
        kind: "work",
        category: "office",
        address: null,
        validFrom: null,
      });
    });

    it("a custom kind label is kept beside other", async () => {
      const res = await call("post", "/places")
        .send({ ...body, category: "other", categoryLabel: "Werkstatt" })
        .expect(201);
      expect(res.body).toMatchObject({ category: "other", categoryLabel: "Werkstatt" });
    });

    it("a kind that contradicts the category is refused", async () => {
      const res = await call("post", "/places")
        .send({ ...body, kind: "work" })
        .expect(400);
      expect(res.body.field).toBe("category");
    });

    it("validUntil before validFrom is refused", async () => {
      const res = await call("post", "/places")
        .send({ ...body, validFrom: "2026-05-01", validUntil: "2026-04-01" })
        .expect(400);
      expect(res.body.field).toBe("validUntil");
    });

    it("a fixed-place change marks every day for the time-at-places rebuild", async () => {
      await prisma.travTrackDirtyDay.create({
        data: { userId, day: new Date("2026-06-01T00:00:00Z"), version: 1n, done: 63 },
      });
      await call("post", "/places").send(body).expect(201);
      const row = await prisma.travTrackDirtyDay.findFirst({ where: { userId } });
      expect(row?.done).toBe(31);
    });

    it("an update from an older client keeps address, category and validity (codex P2)", async () => {
      const made = await call("post", "/places").send(body).expect(201);
      const res = await call("put", `/places/${made.body.id}`)
        .send({
          name: "Kunde Müller",
          kind: "custom",
          lat: 52.52,
          lon: 13.39,
          radiusM: 100,
          window: null,
        })
        .expect(200);
      expect(res.body).toMatchObject({
        category: "customer",
        address: "Friedrichstraße 1, Berlin",
        validFrom: "2026-01-01",
        validUntil: "2026-12-31",
        radiusM: 100,
      });
    });

    it("moving the coordinates drops the old address, which named another spot", async () => {
      const made = await call("post", "/places").send(body).expect(201);
      const res = await call("put", `/places/${made.body.id}`)
        .send({
          name: "Kunde Müller",
          kind: "custom",
          lat: 52.6,
          lon: 13.39,
          radiusM: 100,
          window: null,
        })
        .expect(200);
      expect(res.body.address).toBeNull();
    });
  });
});
