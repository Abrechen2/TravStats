import request from "supertest";
import app from "../../index";
import { prisma } from "../../db";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";

/**
 * `journeySuggestions.enabled` (owner, 2026-12-03): whether the inbox asks what a day segment
 * was. Off for every account unless switched on; an existing account without the column set
 * reads the same default.
 */
describe("settings — journey suggestions switch", () => {
  const username = `journey-switch-${Date.now()}`;
  let cookie: string;
  let userId: string;

  beforeAll(async () => {
    await prisma.user.deleteMany({ where: { username } });
    const user = await prisma.user.create({
      data: { username, passwordHash: await hashPassword("password123") },
    });
    userId = user.id;
    cookie = `auth_token=${generateToken(user.id)}`;
  });

  beforeEach(async () => {
    await prisma.userSettings.deleteMany({ where: { userId } });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { username } });
    await prisma.$disconnect();
  });

  it("GET answers off for an account that never touched it", async () => {
    const res = await request(app).get("/api/v1/settings").set("Cookie", cookie).expect(200);
    expect(res.body.journeySuggestions).toEqual({ enabled: false });
  });

  it("an existing settings row is off too, not on", async () => {
    await prisma.userSettings.create({ data: { userId, data: {} } });
    const res = await request(app).get("/api/v1/settings").set("Cookie", cookie).expect(200);
    expect(res.body.journeySuggestions).toEqual({ enabled: false });
  });

  it("PUT stores it in its column, echoes it and leaves the other switches alone", async () => {
    const put = await request(app)
      .put("/api/v1/settings")
      .set("Cookie", cookie)
      .send({ journeySuggestions: { enabled: true } })
      .expect(200);
    expect(put.body.journeySuggestions).toEqual({ enabled: true });
    expect(put.body.tripSuggestions.enabled).toBe(true);
    expect(
      (await prisma.userSettings.findUniqueOrThrow({ where: { userId } })).journeySuggestionsEnabled
    ).toBe(true);
    const off = await request(app)
      .put("/api/v1/settings")
      .set("Cookie", cookie)
      .send({ journeySuggestions: { enabled: false } })
      .expect(200);
    expect(off.body.journeySuggestions).toEqual({ enabled: false });
  });

  it("PUT refuses an unknown key inside the block", async () => {
    await request(app)
      .put("/api/v1/settings")
      .set("Cookie", cookie)
      .send({ journeySuggestions: { enabled: true, extra: 1 } })
      .expect(400);
  });
});
