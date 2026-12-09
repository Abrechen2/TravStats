import request from "supertest";
import app from "../../index";
import { prisma } from "../../db";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";

jest.mock("../../services/usageStats/appPing", () => ({
  forwardAppPing: jest.fn().mockResolvedValue(true),
  forwardAppInstallErasure: jest.fn().mockResolvedValue(true),
}));
import { forwardAppPing, forwardAppInstallErasure } from "../../services/usageStats/appPing";

const PING = {
  install_id: "install-0001",
  app_version: "1.4.0",
  platform: "ios",
  locale: "de",
  paired: true,
  features_used: ["capture", "globe"],
  location_enabled: true,
  push_enabled: false,
  reported_at: "2026-12-08T10:00:00.000Z",
};

describe("POST /api/v1/app-ping", () => {
  let cookie: string;
  let userId: string;

  beforeAll(async () => {
    await prisma.user.deleteMany({ where: { username: "appping_a" } });
    const user = await prisma.user.create({
      data: { username: "appping_a", passwordHash: await hashPassword("password123") },
    });
    userId = user.id;
    cookie = `auth_token=${generateToken(user.id)}`;
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  beforeEach(() => jest.clearAllMocks());

  it("requires authentication", async () => {
    const res = await request(app).post("/api/v1/app-ping").send(PING);
    expect(res.status).toBe(401);
    expect(forwardAppPing).not.toHaveBeenCalled();
  });

  it("answers 204 and relays exactly the contract payload", async () => {
    const res = await request(app).post("/api/v1/app-ping").set("Cookie", cookie).send(PING);
    expect(res.status).toBe(204);
    expect(forwardAppPing).toHaveBeenCalledWith(PING);
  });

  it("answers 204 even when the relay reports it did not send (consent off)", async () => {
    (forwardAppPing as jest.Mock).mockResolvedValueOnce(false);
    const res = await request(app).post("/api/v1/app-ping").set("Cookie", cookie).send(PING);
    expect(res.status).toBe(204);
  });

  it("rejects a field the contract does not name instead of forwarding it", async () => {
    const res = await request(app)
      .post("/api/v1/app-ping")
      .set("Cookie", cookie)
      .send({ ...PING, latitude: 52.5 });
    expect(res.status).toBe(400);
    expect(forwardAppPing).not.toHaveBeenCalled();
  });

  it("rejects an unknown feature and a bad platform with 400", async () => {
    for (const bad of [{ features_used: ["spyware"] }, { platform: "web" }]) {
      const res = await request(app)
        .post("/api/v1/app-ping")
        .set("Cookie", cookie)
        .send({ ...PING, ...bad });
      expect(res.status).toBe(400);
    }
  });

  it("does not write the payload into any log line", async () => {
    const logger = (await import("../../utils/logger")).default;
    const spies = (["info", "debug", "warn", "error"] as const).map((l) => jest.spyOn(logger, l));
    await request(app).post("/api/v1/app-ping").set("Cookie", cookie).send(PING);
    for (const s of spies) expect(JSON.stringify(s.mock.calls)).not.toContain("install-0001");
    spies.forEach((s) => s.mockRestore());
  });
});

describe("POST /api/v1/app-ping rate limit", () => {
  it("answers 429 per user after ten pings an hour", async () => {
    await prisma.user.deleteMany({ where: { username: "appping_b" } });
    const user = await prisma.user.create({
      data: { username: "appping_b", passwordHash: await hashPassword("password123") },
    });
    const cookie = `auth_token=${generateToken(user.id)}`;
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) {
      codes.push(
        (await request(app).post("/api/v1/app-ping").set("Cookie", cookie).send(PING)).status
      );
    }
    await prisma.user.deleteMany({ where: { id: user.id } });
    expect(codes.slice(0, 10).every((c) => c === 204)).toBe(true);
    expect(codes[10]).toBe(429);
  });
});

describe("DELETE /api/v1/app-ping", () => {
  let cookie: string;
  let userId: string;
  beforeAll(async () => {
    await prisma.user.deleteMany({ where: { username: "appping_c" } });
    const user = await prisma.user.create({
      data: { username: "appping_c", passwordHash: await hashPassword("password123") },
    });
    userId = user.id;
    cookie = `auth_token=${generateToken(user.id)}`;
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: userId } });
  });
  beforeEach(() => jest.clearAllMocks());

  it("requires authentication", async () => {
    const res = await request(app).delete("/api/v1/app-ping").send({ install_id: "abc" });
    expect(res.status).toBe(401);
    expect(forwardAppInstallErasure).not.toHaveBeenCalled();
  });

  it("answers 204 and relays the erasure of that install id", async () => {
    const res = await request(app)
      .delete("/api/v1/app-ping")
      .set("Cookie", cookie)
      .send({ install_id: "install-0001" });
    expect(res.status).toBe(204);
    expect(forwardAppInstallErasure).toHaveBeenCalledWith("install-0001");
  });

  it("rejects a path-unsafe id and extra keys with 400", async () => {
    for (const body of [{ install_id: "../x" }, { install_id: "a", extra: 1 }, {}]) {
      const res = await request(app).delete("/api/v1/app-ping").set("Cookie", cookie).send(body);
      expect(res.status).toBe(400);
    }
    expect(forwardAppInstallErasure).not.toHaveBeenCalled();
  });
});
