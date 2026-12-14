import request from "supertest";
import app from "../../index";
import { prisma } from "../../db";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";

/**
 * A flight whose times were never proven is listed as such (owner, 2026-12-13): the zone
 * completion's default writes and a flight still carrying the legacy mark. Editing a time or
 * confirming it lifts the mark; a legacy-tagged flight is unconfirmed without the column.
 */
describe("unconfirmed flight times", () => {
  let cookie: string;
  let userId: string;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    const user = await prisma.user.create({
      data: {
        username: `flight-unconfirmed-${Date.now()}`,
        passwordHash: await hashPassword("password123"),
      },
    });
    userId = user.id;
    cookie = `auth_token=${generateToken(userId)}`;
    const base = {
      userId,
      depLat: 50.03,
      depLon: 8.57,
      arrLat: 40.64,
      arrLon: -73.78,
      depTimezone: "Europe/Berlin",
      arrTimezone: "America/New_York",
      departureTime: new Date("2026-06-01T08:00:00Z"),
      arrivalTime: new Date("2026-06-01T17:00:00Z"),
    };
    ids.proven = (await prisma.flight.create({ data: { ...base, flightNumber: "XX1" } })).id;
    ids.marked = (
      await prisma.flight.create({ data: { ...base, flightNumber: "XX2", timeUnconfirmed: true } })
    ).id;
    ids.legacy = (
      await prisma.flight.create({
        data: { ...base, flightNumber: "XX3", depTimeSemantics: "LEGACY_FAKE_UTC" },
      })
    ).id;
  });

  afterAll(async () => {
    await prisma.user.delete({ where: { id: userId } }).catch(() => {});
    await prisma.$disconnect();
  });

  const list = async (query = "") => {
    const res = await request(app).get(`/api/v1/flights${query}`).set("Cookie", cookie);
    expect(res.status).toBe(200);
    const rows = (res.body.flights ?? res.body.data ?? res.body) as Array<{
      id: string;
      timeUnconfirmed: boolean;
    }>;
    return rows;
  };

  it("reports and filters the flights whose times were never proven", async () => {
    const all = await list();
    const flag = (id: string) => all.find((f) => f.id === id)?.timeUnconfirmed;
    expect([flag(ids.proven), flag(ids.marked), flag(ids.legacy)]).toEqual([false, true, true]);
    const only = (await list("?timeUnconfirmed=true")).map((f) => f.id).sort();
    expect(only).toEqual([ids.marked, ids.legacy].sort());
  });

  it("preserves the mark when a full update echoes the same instants", async () => {
    const res = await request(app).put(`/api/v1/flights/${ids.marked}`).set("Cookie", cookie).send({
      seatNumber: "12A",
      departureLocal: "2026-06-01T10:00",
      depTimezone: "Europe/Berlin",
      arrivalLocal: "2026-06-01T13:00",
      arrTimezone: "America/New_York",
    });
    expect(res.status).toBe(200);
    expect(await prisma.flight.findUniqueOrThrow({ where: { id: ids.marked } })).toMatchObject({
      timeUnconfirmed: true,
      seatNumber: "12A",
    });
  });

  it("lifts the mark when the account confirms or edits the time", async () => {
    const res = await request(app)
      .put(`/api/v1/flights/${ids.marked}`)
      .set("Cookie", cookie)
      .send({ timeConfirmed: true });
    expect(res.status).toBe(200);
    expect(
      (await prisma.flight.findUniqueOrThrow({ where: { id: ids.marked } })).timeUnconfirmed
    ).toBe(false);
    await prisma.flight.update({ where: { id: ids.marked }, data: { timeUnconfirmed: true } });
    const edit = await request(app)
      .put(`/api/v1/flights/${ids.marked}`)
      .set("Cookie", cookie)
      .send({ departureLocal: "2026-06-01T10:30", depTimezone: "Europe/Berlin" });
    expect(edit.status).toBe(200);
    expect(
      (await prisma.flight.findUniqueOrThrow({ where: { id: ids.marked } })).timeUnconfirmed
    ).toBe(false);
  });

  it("accepts a correction from the first to the second 02:30 in Berlin", async () => {
    await prisma.flight.update({
      where: { id: ids.marked },
      data: {
        departureTime: new Date("2026-10-25T00:30:00Z"),
        arrivalTime: new Date("2026-10-25T11:00:00Z"),
        timeUnconfirmed: true,
      },
    });
    const result = await request(app)
      .put(`/api/v1/flights/${ids.marked}`)
      .set("Cookie", cookie)
      .send({
        departureLocal: "2026-10-25T02:30",
        depTimezone: "Europe/Berlin",
        departureFold: "later",
      });
    expect(result.status).toBe(200);
    expect(await prisma.flight.findUniqueOrThrow({ where: { id: ids.marked } })).toMatchObject({
      departureTime: new Date("2026-10-25T01:30:00Z"),
      timeUnconfirmed: false,
    });
  });
});
