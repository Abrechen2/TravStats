import { describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import request from "supertest";
import app from "../../index";
import { prisma } from "../../db";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";
import { requireUseConsent } from "../../services/externalServices/useConsent";
import { loadPrefs } from "../../services/externalServices/policy";

/**
 * One-time feature notices are a UX record only: stored per account, idempotent,
 * and never read by a server-side gate.
 */
describe("feature notices: acknowledgement store", () => {
  let userId: string;
  let otherId: string;
  let cookie: string;
  let otherCookie: string;
  const base = "/api/v1/settings/external-services/notices";

  const mk = async (name: string) =>
    (
      await prisma.user.create({
        data: {
          username: `fnot-${name}-${Date.now()}`,
          passwordHash: await hashPassword("pw-123456"),
          isActive: true,
        },
      })
    ).id;

  beforeAll(async () => {
    userId = await mk("a");
    otherId = await mk("b");
    cookie = `auth_token=${generateToken(userId)}`;
    otherCookie = `auth_token=${generateToken(otherId)}`;
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: [userId, otherId] } } });
  });

  it("an account that never saw a notice starts with none acknowledged", async () => {
    const res = await request(app).get(base).set("Cookie", cookie).expect(200);
    expect(res.body).toEqual({ acknowledgedNotices: {} });
  });

  it("acknowledging is remembered per account and keeps the first time", async () => {
    const first = await request(app).put(`${base}/mail`).set("Cookie", cookie).expect(200);
    const at = first.body.acknowledgedNotices.mail.at as string;
    expect(typeof at).toBe("string");
    await request(app).put(`${base}/mail`).set("Cookie", cookie).expect(200);
    const again = await request(app).get(base).set("Cookie", cookie).expect(200);
    expect(again.body.acknowledgedNotices.mail.at).toBe(at);
    const other = await request(app).get(base).set("Cookie", otherCookie).expect(200);
    expect(other.body.acknowledgedNotices).toEqual({});
  });

  it("an unknown feature id is refused", async () => {
    await request(app).put(`${base}/nonsense`).set("Cookie", cookie).expect(400);
  });

  it("an acknowledgement does not stand in for a use confirmation", async () => {
    await request(app).put(`${base}/location`).set("Cookie", cookie).expect(200);
    const verdict = await requireUseConsent(
      userId,
      {
        serviceId: "mapMatching",
        host: "router.example.com",
        provider: "valhalla",
        location: "cloud",
        fields: ["points"],
        pointCount: 3,
        privacyZonesApplied: true,
      },
      undefined
    );
    expect(verdict.ok).toBe(false);
  });

  it("writing a standing use permission keeps the acknowledged notices", async () => {
    await request(app).put(`${base}/photos`).set("Cookie", cookie).expect(200);
    await requireUseConsent(
      userId,
      {
        serviceId: "mapMatching",
        host: "router.example.com",
        provider: "valhalla",
        location: "cloud",
        fields: ["points"],
        pointCount: 3,
        privacyZonesApplied: true,
      },
      { mode: "always", target: "valhalla@router.example.com" }
    );
    const prefs = await loadPrefs(userId);
    expect(Object.keys(prefs.acknowledgedNotices)).toEqual(
      expect.arrayContaining(["location", "photos"])
    );
    expect(prefs.useConsent.mapMatching).toBeDefined();
  });
});
