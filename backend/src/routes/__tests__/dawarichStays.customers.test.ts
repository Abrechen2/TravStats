import request from "supertest";
import app from "../../index";
import { prisma } from "../../db";
import { generateToken } from "../../utils/jwt";

jest.mock("../../utils/achievements", () => ({ recheckAchievements: jest.fn(async () => {}) }));

/**
 * "Kunde wählen" (owner 2026-12-09): the picker searches only what the server already holds and
 * says which source each hit came from and why it matches. Invented data throughout.
 */
const PLUGIN_ID = "11111111-1111-4111-8111-111111111111";
let userId: string;
let otherId: string;
let cookie: string;
let stayId: string;
let fetchSpy: jest.SpyInstance;

const stayAt = new Date(Date.UTC(2026, 5, 10, 9));
const stayEnd = new Date(Date.UTC(2026, 5, 10, 11));

beforeAll(async () => {
  const stamp = Date.now();
  userId = (
    await prisma.user.create({
      data: { username: `cust-${stamp}`, passwordHash: "synthetic-test-hash" },
    })
  ).id;
  otherId = (
    await prisma.user.create({
      data: { username: `cust-o-${stamp}`, passwordHash: "synthetic-test-hash" },
    })
  ).id;
  cookie = `auth_token=${generateToken(userId)}`;
  const plugin = await prisma.suggestionPlugin.create({
    data: {
      id: PLUGIN_ID,
      userId,
      name: "Projektarchiv",
      url: "https://plugin.invalid",
      secretEncrypted: "x",
    },
  });
  const base = {
    sourceStartAt: stayAt,
    sourceEndAt: stayEnd,
    sourceLat: 52.52,
    sourceLon: 13.4,
    startAt: stayAt,
    endAt: stayEnd,
    lat: 52.52,
    lon: 13.4,
    zone: "Europe/Berlin",
    pointCount: 4,
  };
  stayId = (
    await prisma.dawarichStay.create({
      data: {
        ...base,
        userId,
        fingerprint: "cust-a",
        evidence: {
          plugins: [
            {
              pluginId: plugin.id,
              pluginName: "Projektarchiv",
              name: "Kunde Nordlicht GmbH",
              address: "Hafenstr. 1, Hamburg",
              externalRef: "P-1",
              lat: 52.5201,
              lon: 13.4001,
              confidence: 0.9,
              distanceM: 20,
            },
          ],
          calendar: {
            uidHash: "u1",
            sourceLabel: "Arbeit",
            title: "Workshop Sonnenfeld AG",
            location: "Musterweg 3, Berlin",
            start: "2026-06-10T08:00:00.000Z",
            end: "2026-06-10T10:00:00.000Z",
          },
        },
      },
    })
  ).id;
  await prisma.dawarichStay.create({
    data: {
      ...base,
      userId,
      fingerprint: "cust-b",
      startAt: new Date(Date.UTC(2026, 2, 1)),
      endAt: new Date(Date.UTC(2026, 2, 1, 1)),
      evidence: {
        calendar: {
          uidHash: "u2",
          sourceLabel: "Arbeit",
          title: "Review Sonnenhof KG",
          start: "2026-03-01T08:00:00.000Z",
          end: "2026-03-01T09:00:00.000Z",
        },
      },
    },
  });
  await prisma.place.create({
    data: {
      userId,
      name: "Sonnenblick Verlag",
      address: "Gartenweg 9",
      lat: 52.5203,
      lon: 13.4003,
      externalRef: `plugin:${PLUGIN_ID}:P-7`,
    },
  });
  await prisma.place.create({
    data: { userId, name: "Sonnen Cafe", lat: 52.5, lon: 13.4, externalRef: "osm:node/1" },
  });
  await prisma.place.create({
    data: {
      userId: otherId,
      name: "Sonnenstern fremd",
      lat: 52.52,
      lon: 13.4,
      externalRef: `plugin:${PLUGIN_ID}:P-9`,
    },
  });
  const source = await prisma.mailIntakeSource.create({
    data: { userId, kind: "imap_folder", host: "imap.invalid", port: 993, username: "u" },
  });
  await prisma.mailIntakeMessage.create({
    data: {
      sourceId: source.id,
      userId,
      messageId: "m1",
      uid: 1,
      subject: "Angebot Sonnenwende GmbH",
      fromAddress: "vertrieb@sonnenwende.example",
      status: "proposed",
      receivedAt: stayAt,
    },
  });
});
afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: { in: [userId, otherId] } } });
});
beforeEach(() => {
  fetchSpy = jest.spyOn(globalThis, "fetch");
});
afterEach(() => fetchSpy.mockRestore());

const search = (query: Record<string, string>) =>
  request(app).get("/api/v1/dawarich-stays/customers/search").query(query).set("Cookie", cookie);

describe("customer search", () => {
  it("finds a customer by name in all three sources and names source and reason", async () => {
    const res = await search({ q: "sonnen" });
    expect(res.status).toBe(200);
    const names = res.body.data.hits.map((h: { name: string }) => h.name).sort();
    expect(names).toEqual(
      [
        "Angebot Sonnenwende GmbH",
        "Review Sonnenhof KG",
        "Sonnenblick Verlag",
        "Workshop Sonnenfeld AG",
      ].sort()
    );
    const bySource = Object.fromEntries(
      res.body.data.hits.map((h: { name: string; source: string }) => [h.name, h.source])
    );
    expect(bySource["Sonnenblick Verlag"]).toBe("plugin");
    expect(bySource["Review Sonnenhof KG"]).toBe("calendar");
    expect(bySource["Angebot Sonnenwende GmbH"]).toBe("mail");
    const place = res.body.data.hits.find((h: { name: string }) => h.name === "Sonnenblick Verlag");
    expect(place).toMatchObject({ sourceName: "Projektarchiv", why: { code: "name" } });
    expect(place.placeId).toEqual(expect.any(String));
  });

  it("never leaks another account's plugin places or non-plugin places", async () => {
    const res = await search({ q: "sonnen" });
    const names = res.body.data.hits.map((h: { name: string }) => h.name);
    expect(names).not.toContain("Sonnenstern fremd");
    expect(names).not.toContain("Sonnen Cafe");
  });

  it("without a query offers the stay's candidate, a near plugin place, the same-day event and the same-day mail", async () => {
    const res = await search({ stayId });
    expect(res.status).toBe(200);
    const hits = res.body.data.hits as {
      name: string;
      why: { code: string; distanceM: number | null };
      pluginRef: unknown;
    }[];
    const by = Object.fromEntries(hits.map((h) => [h.name, h]));
    expect(by["Kunde Nordlicht GmbH"].why.code).toBe("candidate");
    expect(by["Kunde Nordlicht GmbH"].pluginRef).toEqual({
      pluginId: PLUGIN_ID,
      externalRef: "P-1",
    });
    expect(by["Sonnenblick Verlag"].why.code).toBe("distance");
    expect(by["Sonnenblick Verlag"].why.distanceM).toBeLessThan(100);
    expect(by["Workshop Sonnenfeld AG"].why.code).toBe("sameDay");
    expect(by["Angebot Sonnenwende GmbH"].why.code).toBe("sameDay");
    expect(by["Review Sonnenhof KG"]).toBeUndefined();
    expect(hits[0].name).toBe("Kunde Nordlicht GmbH");
  });

  it("says truncated when older stays were not read, instead of missing a customer silently", async () => {
    const old = (i: number) => ({
      userId,
      fingerprint: `cust-old-${i}`,
      sourceStartAt: new Date(Date.UTC(2020, 0, 1, 0, i)),
      sourceEndAt: new Date(Date.UTC(2020, 0, 1, 0, i, 30)),
      sourceLat: 1,
      sourceLon: 1,
      startAt: new Date(Date.UTC(2020, 0, 1, 0, i)),
      endAt: new Date(Date.UTC(2020, 0, 1, 0, i, 30)),
      lat: 1,
      lon: 1,
      zone: "UTC",
      pointCount: 1,
      evidence: {},
    });
    const before = await search({ q: "sonnen" });
    expect(before.body.data.truncated).toBe(false);
    await prisma.dawarichStay.createMany({
      data: Array.from({ length: 1000 }, (_, i) => old(i)),
    });
    const after = await search({ q: "sonnen" });
    expect(after.body.data.truncated).toBe(true);
    await prisma.dawarichStay.deleteMany({
      where: { userId, fingerprint: { startsWith: "cust-old-" } },
    });
  });

  it("sends nothing outbound", async () => {
    await search({ q: "sonnen", stayId });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("is rejected without q or stayId and for a foreign stay", async () => {
    expect((await search({})).status).toBe(400);
    const other = await prisma.dawarichStay.create({
      data: {
        userId: otherId,
        fingerprint: "cust-x",
        sourceStartAt: stayAt,
        sourceEndAt: stayEnd,
        sourceLat: 1,
        sourceLon: 1,
        startAt: stayAt,
        endAt: stayEnd,
        lat: 1,
        lon: 1,
        zone: "UTC",
        pointCount: 1,
        evidence: {},
      },
    });
    expect((await search({ stayId: other.id })).status).toBe(404);
  });

  it("requires a login", async () => {
    const res = await request(app).get("/api/v1/dawarich-stays/customers/search?q=a");
    expect(res.status).toBe(401);
  });
});
