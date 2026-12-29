import request from "supertest";

const mails: Array<{ to: unknown; args: unknown[] }> = [];
jest.mock("../../services/emailService", () => ({
  sendPasswordResetEmail: jest.fn(async (...args: unknown[]) => {
    mails.push({ to: args[0], args });
  }),
}));

import { app } from "../../index";
import { prisma } from "../../db";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";
import { generateApiToken } from "../../utils/apiTokens";
import { SMTP_CONFIG_ID } from "../admin/smtp";

/** Release audit 1.0 (2026-12-28): what a paired phone's token and broken input can do. */
const NAME = "audit10-owner";
let userId = "";
let bearer = "";
let cookie = "";

const wipe = () => prisma.user.deleteMany({ where: { username: NAME } });

beforeAll(async () => {
  await wipe();
  const user = await prisma.user.create({
    data: {
      username: NAME,
      passwordHash: await hashPassword("Owner-pass-123!"),
      notificationEmail: "owner@example.com",
    },
  });
  userId = user.id;
  cookie = `auth_token=${generateToken(user.id)}`;
  const gen = await generateApiToken();
  await prisma.apiToken.create({
    data: { userId, label: "phone", scope: "write", lookupHash: gen.lookupHash, hash: gen.hash },
  });
  bearer = gen.plaintext;
  const smtp = {
    host: "smtp.invalid",
    port: 587,
    username: "u",
    password: "p",
    fromEmail: "n@example.com",
    enabled: true,
  };
  await prisma.smtpConfig.upsert({
    where: { id: SMTP_CONFIG_ID },
    create: { id: SMTP_CONFIG_ID, ...smtp },
    update: smtp,
  });
});

afterAll(async () => {
  await prisma.smtpConfig.deleteMany({ where: { id: SMTP_CONFIG_ID } });
  await wipe();
  await prisma.$disconnect();
});

const phone = (r: request.Test) => r.set("Authorization", `Bearer ${bearer}`);

describe("a phone token and the password reset address", () => {
  it("cannot redirect the owner's password reset to another inbox", async () => {
    await phone(request(app).put("/api/v1/settings/notifications")).send({
      notificationEmail: "thief@example.net",
    });
    await request(app).post("/api/v1/auth/forgot-password").send({ username: NAME });
    await new Promise((r) => setTimeout(r, 300));
    expect(JSON.stringify(mails)).not.toContain("thief@example.net");
  });
});

describe("hostile trip input never ends in a 5xx", () => {
  const cases: Array<[string, unknown]> = [
    ["empty object", {}],
    ["array body", []],
    ["null name", { name: null }],
    [
      "emoji, RTL and combining marks",
      { name: "👨‍👩‍👧‍👦 שלום é", startDate: "2026-01-01", endDate: "2026-01-02" },
    ],
    ["NUL byte", { name: "a\u0000b", startDate: "2026-01-01", endDate: "2026-01-02" }],
    ["lone surrogate", { name: "a\ud800b", startDate: "2026-01-01", endDate: "2026-01-02" }],
    [
      "200,000 characters",
      { name: "x".repeat(200_000), startDate: "2026-01-01", endDate: "2026-01-02" },
    ],
    ["impossible date", { name: "t", startDate: "2026-02-31", endDate: "2026-13-01" }],
    ["year 275760", { name: "t", startDate: "+275760-09-13", endDate: "+275760-09-13" }],
    ["__proto__", JSON.parse('{"name":"t","__proto__":{"isAdmin":true}}')],
  ];
  it.each(cases)("%s", async (_n, body) => {
    const res = await phone(request(app).post("/api/v1/trips")).send(body as object);
    expect(res.status).toBeLessThan(500);
  });
  it("cut-off JSON", async () => {
    const res = await phone(request(app).post("/api/v1/trips"))
      .set("Content-Type", "application/json")
      .send('{"name":"a');
    expect(res.status).toBe(400);
  });
  it.each([
    "/trips/%00",
    "/trips/not-an-id",
    "/trips/" + "9".repeat(3000),
    "/flights?limit=-1",
    "/flights?limit=1e99",
    "/flights?page=NaN",
  ])("GET %s", async (path) => {
    const res = await phone(request(app).get("/api/v1" + path));
    expect(res.status).toBeLessThan(500);
  });
});

describe("sessions", () => {
  it.each(["Bearer ", "Bearer ts_pat_x", "Bearer " + "a".repeat(5000), "Basic abc"])(
    "a bad header (%#) is a 401",
    async (h) => {
      expect((await request(app).get("/api/v1/trips").set("Authorization", h)).status).toBe(401);
    }
  );
  it("a revoked phone token is a 401 at once", async () => {
    await prisma.apiToken.updateMany({ where: { userId }, data: { revokedAt: new Date() } });
    expect((await phone(request(app).get("/api/v1/trips"))).status).toBe(401);
  });
  it("the browser session is not affected by it", async () => {
    expect((await request(app).get("/api/v1/trips").set("Cookie", cookie)).status).toBe(200);
  });
});
