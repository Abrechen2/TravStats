import request from "supertest";

import app from "../../../index";
import { prisma } from "../../../db";
import { generateToken } from "../../../utils/jwt";
import { hashPassword } from "../../../utils/password";
import { dayWindows } from "../../../shared/time/travelDay";
import { homeSpansOf, recordHomeZone } from "../homeZoneSpans";

/**
 * ADR 0004: a profile zone change is dated. Before `home_zone_spans` a changed
 * zone silently re-cut every day already lived.
 */

const USER = "homezonespansuser";

describe("home zone spans", () => {
  let userId: string;
  let cookie: string;

  beforeAll(async () => {
    await prisma.user.deleteMany({ where: { username: USER } });
    const u = await prisma.user.create({
      data: { username: USER, passwordHash: await hashPassword("password123") },
    });
    userId = u.id;
    cookie = `auth_token=${generateToken(u.id)}`;
  });
  beforeEach(async () => {
    await prisma.homeZoneSpan.deleteMany({ where: { userId } });
    await prisma.userSettings.deleteMany({ where: { userId } });
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { username: USER } });
    await prisma.$disconnect();
  });

  it("holds the first zone since ever and dates a change from the moment it is made", async () => {
    await recordHomeZone(userId, "Europe/Berlin", prisma, new Date("2026-09-01T10:00:00Z"));
    await recordHomeZone(userId, "America/New_York", prisma, new Date("2026-12-01T10:00:00Z"));
    expect(await homeSpansOf(userId)).toEqual([
      { fromAt: null, zone: "Europe/Berlin" },
      { fromAt: "2026-12-01T10:00:00.000Z", zone: "America/New_York" },
    ]);
  });

  it("leaves the days before a profile change cut as they were, and writes nothing for the same zone", async () => {
    await recordHomeZone(userId, "Europe/Berlin", prisma, new Date("2026-09-01T10:00:00Z"));
    const again = await recordHomeZone(
      userId,
      "Europe/Berlin",
      prisma,
      new Date("2026-10-01T10:00:00Z")
    );
    expect(again.recorded).toBe(false);
    const before = dayWindows("2026-11-20", { homeSpans: await homeSpansOf(userId) });
    await recordHomeZone(userId, "America/New_York", prisma, new Date("2026-12-01T10:00:00Z"));
    const after = dayWindows("2026-11-20", { homeSpans: await homeSpansOf(userId) });
    expect(after).toEqual(before);
    expect(after.windows[0].zone).toBe("Europe/Berlin");
  });

  it("is written by PUT /settings/profile-zone and by PUT /settings when the zone changes", async () => {
    await request(app)
      .put("/api/v1/settings/profile-zone")
      .set("Cookie", cookie)
      .send({ zone: "Europe/Berlin" })
      .expect(200);
    await request(app)
      .put("/api/v1/settings/profile-zone")
      .set("Cookie", cookie)
      .send({ zone: "Europe/Berlin" })
      .expect(200);
    await request(app)
      .put("/api/v1/settings/profile-zone")
      .set("Cookie", cookie)
      .send({ zone: "Asia/Tokyo" })
      .expect(200);
    const spans = await homeSpansOf(userId);
    expect(spans.map((s) => s.zone)).toEqual(["Europe/Berlin", "Asia/Tokyo"]);
    expect(spans[0].fromAt).toBeNull();

    await request(app)
      .put("/api/v1/settings")
      .set("Cookie", cookie)
      .send({ display: { timezone: "America/Chicago" } })
      .expect(200);
    expect((await homeSpansOf(userId)).map((s) => s.zone)).toEqual([
      "Europe/Berlin",
      "Asia/Tokyo",
      "America/Chicago",
    ]);
  });
});
