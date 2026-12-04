import request from "supertest";
import app from "../../index";
import { prisma } from "../../db";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";
import * as engine from "../../services/tripSuggestions/engine";
import * as evidenceCache from "../../services/tripSuggestions/calendarEvidenceCache";
import { sourcesOverviewSchema } from "../../services/openapi/paths/sources";
import { resetDiskCache } from "../../services/readiness/context";

/**
 * `GET /api/v1/sources/overview` (spec 2026-12-04, phase 2): the board in one call,
 * from stored state only, with a stable `idleReason` per quiet card — and the four
 * "why idle" readiness checks behind it.
 */

const PATH = "/api/v1/sources/overview";
const NAMES = ["srcov_user", "demo"];

interface Card {
  id: string;
  state: string;
  code: string;
  values: Record<string, string | number>;
  idleReason: string | null;
  fix: string | null;
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
}

describe("Sources overview API", () => {
  let userId: string;
  let cookie: string;
  let demoCookie: string;

  const overview = async (c = cookie) => {
    const res = await request(app).get(PATH).set("Cookie", c);
    expect(res.status).toBe(200);
    return res.body as { demo: boolean; cards: Card[]; setup: Record<string, unknown> };
  };
  const cardOf = async (id: string, c = cookie): Promise<Card> => {
    const card = (await overview(c)).cards.find((x) => x.id === id);
    if (!card) throw new Error(`no card ${id}`);
    return card;
  };
  const readinessItem = async (id: string) => {
    const res = await request(app).get("/api/v1/readiness").set("Cookie", cookie);
    return (res.body.items as Array<{ id: string; status: string; count: number | null }>).find(
      (i) => i.id === id
    );
  };

  beforeAll(async () => {
    await prisma.user.deleteMany({ where: { username: { in: NAMES } } });
    const mk = async (username: string, isDemo: boolean) =>
      prisma.user.create({
        data: {
          username,
          passwordHash: await hashPassword("password123"),
          isAdmin: false,
          isDemo,
          readinessAckVersion: "2.7.0",
        },
      });
    const user = await mk(NAMES[0], false);
    const demo = await mk(NAMES[1], true);
    userId = user.id;
    cookie = `auth_token=${generateToken(user.id)}`;
    demoCookie = `auth_token=${generateToken(demo.id)}`;
  });

  beforeEach(async () => {
    resetDiskCache();
    await prisma.calendarRule.deleteMany({ where: { userId } });
    await prisma.calendarSource.deleteMany({ where: { userId } });
    await prisma.suggestionPlugin.deleteMany({ where: { userId } });
    await prisma.mailIntakeSource.deleteMany({ where: { userId } });
    await prisma.placeList.deleteMany({ where: { userId } });
    await prisma.userSettings.deleteMany({ where: { userId } });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { username: { in: NAMES } } });
  });

  it("needs a session", async () => {
    expect((await request(app).get(PATH)).status).toBe(401);
  });

  it("answers the documented shape, every card once, for a fresh account", async () => {
    const res = await request(app).get(PATH).set("Cookie", cookie);
    expect(res.status).toBe(200);
    expect(sourcesOverviewSchema.safeParse(res.body).success).toBe(true);
    expect(res.headers["cache-control"]).toContain("no-store");
    const body = res.body as { demo: boolean; cards: Card[] };
    expect(body.demo).toBe(false);
    expect(new Set(body.cards.map((c) => c.id)).size).toBe(14);
    const calendar = body.cards.find((c) => c.id === "calendar")!;
    expect(calendar).toMatchObject({
      state: "idle",
      idleReason: "reason.calendar.none",
      fix: "/settings/quellen#ttCalendar",
    });
  });

  it("computes from stored state: never runs the suggestion engine or reads a calendar", async () => {
    const compute = jest.spyOn(engine, "computeTripSuggestions");
    const refresh = jest.spyOn(evidenceCache, "startRefresh");
    const read = jest.spyOn(evidenceCache, "readCalendarEvidence");
    await prisma.calendarSource.create({
      data: { userId, label: "Work", kind: "ics", icsHost: "cal.example.org" },
    });
    await overview();
    expect(compute).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    compute.mockRestore();
    refresh.mockRestore();
    read.mockRestore();
  });

  it("says trip suggestions are on but no purpose is chosen (G14), and the readiness check agrees", async () => {
    const card = await cardOf("tripSuggestions");
    expect(card.state).toBe("idle");
    expect(card.idleReason).toBe("reason.trips.noPurpose");
    expect((await readinessItem("user.tripPurposes"))?.status).toBe("needsAction");

    await prisma.userSettings.create({
      data: {
        userId,
        data: {},
        tripSuggestionPurposes: {
          business: { enabled: false, requireEvidence: false },
          private: { enabled: true },
        },
      },
    });
    expect((await cardOf("tripSuggestions")).state).toBe("ready");
    expect((await readinessItem("user.tripPurposes"))?.status).toBe("ready");
  });

  it("says an enabled mailbox without an authserv-id attaches nothing (R7)", async () => {
    await prisma.mailIntakeSource.create({
      data: {
        userId,
        kind: "imap_folder",
        host: "imap.example.org",
        port: 993,
        username: "me",
        enabled: true,
      },
    });
    const documents = await cardOf("documents");
    expect(documents).toMatchObject({
      state: "idle",
      idleReason: "reason.documents.noAuthserv",
      fix: "/settings/daten#daten-einlesen",
    });
    expect((await readinessItem("user.mailAutoAttach"))?.status).toBe("needsAction");

    await prisma.mailIntakeSource.update({
      where: { userId },
      data: { authservId: "mx.example.org" },
    });
    expect((await cardOf("documents")).state).toBe("ready");
    expect((await readinessItem("user.mailAutoAttach"))?.status).toBe("ready");
  });

  it("says a calendar source with no rule gives no purpose", async () => {
    await prisma.calendarSource.create({
      data: { userId, label: "Work", kind: "ics", icsHost: "cal.example.org", lastStatus: "ok" },
    });
    expect((await cardOf("calendarRules")).idleReason).toBe("reason.rules.none");
    expect((await readinessItem("user.calendarNoRule"))?.status).toBe("needsAction");
  });

  it("a rule bound to a paused calendar does not count as a rule for the enabled one", async () => {
    await prisma.calendarSource.create({
      data: { userId, label: "Work", kind: "ics", icsHost: "cal.example.org", lastStatus: "ok" },
    });
    const paused = await prisma.calendarSource.create({
      data: { userId, label: "Old", kind: "ics", icsHost: "old.example.org", enabled: false },
    });
    await prisma.calendarRule.create({
      data: { userId, position: 0, kind: "calendar", sourceId: paused.id, purpose: "business" },
    });
    expect((await cardOf("calendarRules")).idleReason).toBe("reason.rules.none");
    expect((await readinessItem("user.calendarNoRule"))?.status).toBe("needsAction");
  });

  it("names a failing source with its stored kind and time, and counts it in readiness", async () => {
    const checkedAt = new Date("2026-12-01T08:00:00Z");
    await prisma.calendarSource.create({
      data: {
        userId,
        label: "Work",
        kind: "ics",
        icsHost: "cal.example.org",
        lastStatus: "unreachable",
        lastCheckedAt: checkedAt,
      },
    });
    const calendar = await cardOf("calendar");
    expect(calendar).toMatchObject({
      state: "error",
      idleReason: "error.calendar",
      values: { kind: "unreachable" },
      lastErrorAt: checkedAt.toISOString(),
      lastSuccessAt: null,
    });
    const item = await readinessItem("user.sourcesFailing");
    expect(item?.status).toBe("needsAction");
    expect(item?.count).toBe(1);
  });

  it("says a paused plugin is paused, not missing", async () => {
    await prisma.suggestionPlugin.create({
      data: {
        userId,
        name: "Archive",
        url: "https://plugin.example.org",
        secretEncrypted: "x",
        enabled: false,
      },
    });
    expect((await cardOf("plugins")).idleReason).toBe("reason.paused");
    expect((await cardOf("pluginEvidence")).idleReason).toBe("reason.needsPlugin");
  });

  it("counts the brand rules on the chains card", async () => {
    expect((await cardOf("chains")).code).toBe("info.chains");
    const list = await prisma.placeList.create({ data: { userId, name: "Coffee" } });
    await prisma.placeListBrandRule.createMany({
      data: [
        { listId: list.id, userId, brandWikidataId: "Q37158", brandName: "Starbucks" },
        { listId: list.id, userId, brandWikidataId: "Q38076", brandName: "McDonald's" },
      ],
    });
    const chains = await cardOf("chains");
    expect(chains).toMatchObject({ state: "ready", code: "ready.chains" });
    expect(chains.values).toMatchObject({ count: 2, pending: 0 });
  });

  it("tells the shared demo account a feature is not available there, not unknown", async () => {
    const body = await overview(demoCookie);
    expect(body.demo).toBe(true);
    for (const id of ["calendar", "mail", "plugins", "photos", "calendarRules", "documents"]) {
      const card = body.cards.find((c) => c.id === id)!;
      expect(card.state).toBe("demo");
      expect(card.idleReason).toBe("reason.demo");
      expect(card.fix).toBeNull();
    }
    expect(body.cards.find((c) => c.id === "tripSuggestions")!.state).not.toBe("demo");
  });
});
