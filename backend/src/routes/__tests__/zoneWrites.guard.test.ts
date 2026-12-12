/**
 * rc.10 zone completeness, the guard (ADR 0002 D2): every write path that takes
 * a time tied to a place either stores the place's zone next to it, with the
 * local time read back equal to the one sent, or refuses with a coded 4xx.
 * A path that answers 500, or 201 with a null zone, fails here.
 */
import request from "supertest";
import app from "../../index";
import { prisma } from "../../db";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";
import { toLocal } from "../../shared/time/instant";

const STATIONS = {
  departureStation: { name: "Kiel", lat: 54.32, lon: 10.14, country: "DE" },
  arrivalStation: { name: "Oslo", lat: 59.9, lon: 10.75, country: "NO" },
};
const NO_POSITION = {
  departureStation: { name: "Nowhere A", country: "DE" },
  arrivalStation: { name: "Nowhere B", country: "NO" },
};
const LOCAL = { departureLocal: "2026-10-15T14:00", arrivalLocal: "2026-10-16T10:00" };

interface Path {
  name: string;
  url: string;
  withPosition: Record<string, unknown>;
  withoutPosition: Record<string, unknown>;
  read: (userId: string) => Promise<{ zone: string | null; local: string | null }[]>;
}

const iso = (d: Date | null, zone: string | null) =>
  d && zone ? toLocal(d, zone).local.slice(0, 16) : null;
const rideRead = (model: "ferryJourney" | "busJourney" | "railJourney") => async (id: string) => {
  const rows = await (
    prisma[model] as unknown as {
      findMany: (
        a: object
      ) => Promise<{ depTimezone: string | null; departureTime: Date | null }[]>;
    }
  ).findMany({ where: { userId: id } });
  return rows.map((r) => ({ zone: r.depTimezone, local: iso(r.departureTime, r.depTimezone) }));
};

const flightBody = (dep: object, arr: object, extra: object = {}) => ({
  flightNumber: "LH2001",
  departure: dep,
  arrival: arr,
  departureLocal: "2026-11-02T08:00",
  arrivalLocal: "2026-11-02T09:00",
  ...extra,
});

const PATHS: Path[] = ["ferry", "bus", "rail"].map((kind) => ({
  name: kind,
  url: `/api/v1/${kind}`,
  withPosition: { ...STATIONS, ...LOCAL },
  withoutPosition: { ...NO_POSITION, ...LOCAL },
  read: rideRead(`${kind}Journey` as "ferryJourney"),
}));
PATHS.push({
  name: "flights",
  url: "/api/v1/flights",
  withPosition: flightBody(
    { iata: "FRA", lat: 50.03, lon: 8.57 },
    { iata: "MUC", lat: 48.35, lon: 11.79 }
  ),
  withoutPosition: flightBody({ iata: "QQA" }, { iata: "QQB" }),
  read: async (id) =>
    (await prisma.flight.findMany({ where: { userId: id } })).map((f) => ({
      zone: f.depTimezone,
      local: iso(f.departureTime, f.depTimezone),
    })),
});

describe("every write path with a place-tied time writes the zone or refuses (rc.10)", () => {
  let userId: string;
  let cookie: string;
  beforeAll(async () => {
    userId = (
      await prisma.user.create({
        data: {
          username: `zoneguard-${Date.now()}`,
          passwordHash: await hashPassword("pw-guard-123"),
        },
      })
    ).id;
    cookie = `auth_token=${generateToken(userId)}`;
  });
  afterAll(async () => {
    await prisma.flight.deleteMany({ where: { userId } });
    await prisma.ferryJourney.deleteMany({ where: { userId } });
    await prisma.busJourney.deleteMany({ where: { userId } });
    await prisma.railJourney.deleteMany({ where: { userId } });
    await prisma.user.delete({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it.each(PATHS)("$name: a position yields a zone and the local time that was sent", async (p) => {
    const res = await request(app).post(p.url).set("Cookie", cookie).send(p.withPosition);
    expect(res.status).toBe(201);
    const rows = await p.read(userId);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.zone).not.toBeNull();
      expect(r.local).toBe(p.name === "flights" ? "2026-11-02T08:00" : LOCAL.departureLocal);
    }
  });

  it.each(PATHS)("$name: no position and no zone is a coded 4xx, never a 500", async (p) => {
    const res = await request(app).post(p.url).set("Cookie", cookie).send(p.withoutPosition);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
    expect(typeof res.body.code).toBe("string");
  });
});
