import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";
import { generateApiToken } from "../../utils/apiTokens";
import { generatePairingCode } from "../../services/pairing/pairingService";
import { ensureAdminSettingsRow } from "../../services/adminSettingsRow";

/**
 * PUT/GET/DELETE /api/v1/devices/me/push — a paired phone registers its push
 * token and X25519 key (Companion spec §3.2, TravStats#156). The token and
 * the key never come back out, and a revoked pairing forgets them.
 */
const KEY = Buffer.alloc(32, 7).toString("base64url");
const body = {
  platform: "ios",
  token: "a".repeat(64),
  apnsEnvironment: "production",
  publicKey: KEY,
  flightChanges: true,
  reminders: false,
  locale: "de",
};

async function pairedToken(
  userId: string,
  deviceId: string,
  scope = "write"
): Promise<{ plaintext: string; id: string }> {
  const gen = await generateApiToken();
  const row = await prisma.apiToken.create({
    data: {
      userId,
      label: deviceId,
      scope,
      lookupHash: gen.lookupHash,
      hash: gen.hash,
      deviceId,
    },
  });
  return { plaintext: gen.plaintext, id: row.id };
}

describe("Device push registration", () => {
  let userId: string;
  let cookie: string;

  beforeAll(async () => {
    await prisma.user.deleteMany({ where: { username: "devicepush_a" } });
    const u = await prisma.user.create({
      data: { username: "devicepush_a", passwordHash: await hashPassword("password123") },
    });
    userId = u.id;
    cookie = `auth_token=${generateToken(u.id)}`;
    await ensureAdminSettingsRow();
  });

  afterAll(async () => {
    await prisma.devicePush.deleteMany({ where: { userId } });
    await prisma.pairingCode.deleteMany({ where: { userId } });
    await prisma.apiToken.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("stores a registration and never returns the token or the key", async () => {
    const pat = await pairedToken(userId, "dev-store");
    const auth = { Authorization: `Bearer ${pat.plaintext}` };
    const put = await request(app).put("/api/v1/devices/me/push").set(auth).send(body);
    expect(put.status).toBe(200);
    expect(put.body).toEqual({ registered: true, serverPushEnabled: false });

    const get = await request(app).get("/api/v1/devices/me/push").set(auth);
    expect(get.status).toBe(200);
    expect(get.body).toEqual({
      platform: "ios",
      flightChanges: true,
      reminders: false,
      locale: "de",
      mutedTripIds: [],
      serverPushEnabled: false,
    });
    expect(JSON.stringify(get.body)).not.toContain(body.token);
    expect(JSON.stringify(get.body)).not.toContain(KEY);

    await request(app)
      .put("/api/v1/devices/me/push")
      .set(auth)
      .send({ ...body, reminders: true })
      .expect(200);
    const rows = await prisma.devicePush.findMany({ where: { apiTokenId: pat.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0].reminders).toBe(true);
  });

  // forgejo#286: the per-trip reminder mute travels with the registration.
  it("stores the muted trips, returns them, and keeps them when a re-registration omits them", async () => {
    const pat = await pairedToken(userId, "dev-mute");
    const auth = { Authorization: `Bearer ${pat.plaintext}` };
    await request(app)
      .put("/api/v1/devices/me/push")
      .set(auth)
      .send({ ...body, mutedTripIds: ["trip-a", "trip-b", "trip-a"] })
      .expect(200);
    const get = await request(app).get("/api/v1/devices/me/push").set(auth).expect(200);
    expect(get.body.mutedTripIds).toEqual(["trip-a", "trip-b"]);

    // A token rotation that does not know the list must not wipe it.
    await request(app)
      .put("/api/v1/devices/me/push")
      .set(auth)
      .send({ ...body, token: "b".repeat(64) })
      .expect(200);
    const kept = await request(app).get("/api/v1/devices/me/push").set(auth).expect(200);
    expect(kept.body.mutedTripIds).toEqual(["trip-a", "trip-b"]);

    await request(app)
      .put("/api/v1/devices/me/push")
      .set(auth)
      .send({ ...body, mutedTripIds: [] })
      .expect(200);
    const cleared = await request(app).get("/api/v1/devices/me/push").set(auth).expect(200);
    expect(cleared.body.mutedTripIds).toEqual([]);
  });

  it("tells the phone when the admin has switched push on", async () => {
    const pat = await pairedToken(userId, "dev-admin");
    const admin = await prisma.adminSettings.findFirst({ orderBy: { id: "asc" } });
    await prisma.adminSettings.update({ where: { id: admin!.id }, data: { pushEnabled: true } });
    try {
      const res = await request(app)
        .put("/api/v1/devices/me/push")
        .set({ Authorization: `Bearer ${pat.plaintext}` })
        .send(body);
      expect(res.body).toEqual({ registered: true, serverPushEnabled: true });
    } finally {
      await prisma.adminSettings.update({ where: { id: admin!.id }, data: { pushEnabled: false } });
    }
  });

  it("refuses a browser session — this route is for a paired phone", async () => {
    const res = await request(app).put("/api/v1/devices/me/push").set("Cookie", cookie).send(body);
    expect(res.status).toBe(400);
  });

  it.each([
    ["an unknown platform", { platform: "web" }],
    ["a key that is not 32 bytes", { publicKey: Buffer.alloc(31).toString("base64url") }],
    ["a token with spaces", { token: "not a token at all" }],
    ["an unknown field", { extra: 1 }],
    ["muted trips that are not a list of ids", { mutedTripIds: "trip-a" }],
    ["more than 500 muted trips", { mutedTripIds: Array.from({ length: 501 }, (_, i) => `t${i}`) }],
  ])("400s %s", async (_label, patch) => {
    const pat = await pairedToken(userId, `dev-bad-${Math.random()}`);
    const res = await request(app)
      .put("/api/v1/devices/me/push")
      .set({ Authorization: `Bearer ${pat.plaintext}` })
      .send({ ...body, ...patch });
    expect(res.status).toBe(400);
  });

  it("refuses a read-only token to register or forget a phone", async () => {
    const pat = await pairedToken(userId, "dev-read-only", "read");
    const auth = { Authorization: `Bearer ${pat.plaintext}` };
    await request(app).put("/api/v1/devices/me/push").set(auth).send(body).expect(403);
    await request(app).delete("/api/v1/devices/me/push").set(auth).expect(403);
    expect(await prisma.devicePush.findUnique({ where: { apiTokenId: pat.id } })).toBeNull();
    // Reading its own state stays allowed.
    await request(app).get("/api/v1/devices/me/push").set(auth).expect(404);
  });

  it("moves a phone between accounts without transferring mutes or touching other environments", async () => {
    const endpoint = "/api/v1/devices/me/push";
    const old = await pairedToken(userId, "old-account");
    const sandbox = await pairedToken(userId, "sandbox");
    const android = await pairedToken(userId, "android");
    const account = await prisma.user.create({
      data: { username: "switch-" + userId, passwordHash: await hashPassword("password123") },
    });
    try {
      const current = await pairedToken(account.id, "new-account");
      const register = (pat: typeof old, patch: object) =>
        request(app)
          .put(endpoint)
          .set("Authorization", `Bearer ${pat.plaintext}`)
          .send({ ...body, token: "c".repeat(64), ...patch })
          .expect(200);
      await register(old, { mutedTripIds: ["private-trip"] });
      await prisma.devicePush.update({
        where: { apiTokenId: old.id },
        data: { apnsEnvironment: null },
      });
      await register(sandbox, { apnsEnvironment: "sandbox" });
      await register(android, { platform: "android" });
      await register(current, {});
      await request(app).get(endpoint).set("Authorization", `Bearer ${old.plaintext}`).expect(404);
      const fresh = await request(app)
        .get(endpoint)
        .set("Authorization", `Bearer ${current.plaintext}`)
        .expect(200);
      expect(fresh.body.mutedTripIds).toEqual([]);
      expect(
        await prisma.devicePush.count({
          where: { apiTokenId: { in: [sandbox.id, android.id] } },
        })
      ).toBe(2);

      // Whichever concurrent claim wins, a relay address has only one owner.
      await Promise.all([
        register(old, { platform: "android" }),
        register(current, { platform: "android" }),
      ]);
      expect(
        await prisma.devicePush.count({
          where: { platform: "android", token: "c".repeat(64) },
        })
      ).toBe(1);
    } finally {
      await prisma.user.delete({ where: { id: account.id } });
    }
  });

  it("requires a fresh registration for a surviving legacy duplicate and keeps its mutes", async () => {
    const pat = await pairedToken(userId, "dev-blocked");
    const auth = { Authorization: `Bearer ${pat.plaintext}` };
    const endpoint = "/api/v1/devices/me/push";
    const payload = { ...body, token: "k".repeat(64) };
    await request(app)
      .put(endpoint)
      .set(auth)
      .send({ ...payload, mutedTripIds: ["keep"] })
      .expect(200);
    await prisma.devicePush.update({
      where: { apiTokenId: pat.id },
      data: { needsRegistration: true },
    });
    await request(app).get(endpoint).set(auth).expect(404);
    await request(app).put(endpoint).set(auth).send(payload).expect(200);
    const fresh = await request(app).get(endpoint).set(auth).expect(200);
    expect(fresh.body.mutedTripIds).toEqual(["keep"]);
  });

  it("clears rejection only on a real endpoint change", async () => {
    const pat = await pairedToken(userId, "dev-rejection");
    const register = (apnsEnvironment: string) =>
      request(app)
        .put("/api/v1/devices/me/push")
        .set("Authorization", `Bearer ${pat.plaintext}`)
        .send({ ...body, apnsEnvironment })
        .expect(200);
    const where = { apiTokenId: pat.id };
    await register("sandbox");
    await prisma.devicePush.update({ where, data: { tokenRejectedAt: new Date() } });
    await register("sandbox");
    expect((await prisma.devicePush.findUniqueOrThrow({ where })).tokenRejectedAt).not.toBeNull();
    await register("production");
    expect((await prisma.devicePush.findUniqueOrThrow({ where })).tokenRejectedAt).toBeNull();
  });

  it("ignores apnsEnvironment on Android", async () => {
    const pat = await pairedToken(userId, "dev-android");
    await request(app)
      .put("/api/v1/devices/me/push")
      .set({ Authorization: `Bearer ${pat.plaintext}` })
      .send({ ...body, platform: "android" })
      .expect(200);
    const row = await prisma.devicePush.findUnique({ where: { apiTokenId: pat.id } });
    expect(row?.apnsEnvironment).toBeNull();
  });

  it("DELETE forgets the registration; GET then says not registered", async () => {
    const pat = await pairedToken(userId, "dev-delete");
    const auth = { Authorization: `Bearer ${pat.plaintext}` };
    await request(app).put("/api/v1/devices/me/push").set(auth).send(body).expect(200);
    await request(app).delete("/api/v1/devices/me/push").set(auth).expect(204);
    const get = await request(app).get("/api/v1/devices/me/push").set(auth);
    expect(get.status).toBe(404);
    expect(get.body).toEqual({ error: "not_registered", serverPushEnabled: false });
  });

  describe("a revoked pairing forgets the push registration", () => {
    it("on unpair", async () => {
      const pat = await pairedToken(userId, "dev-unpair");
      const auth = { Authorization: `Bearer ${pat.plaintext}` };
      await request(app).put("/api/v1/devices/me/push").set(auth).send(body).expect(200);
      await request(app).post("/api/v1/pairing/unpair").set(auth).expect(200);
      expect(await prisma.devicePush.findUnique({ where: { apiTokenId: pat.id } })).toBeNull();
    });

    it("on re-pairing the same device", async () => {
      const first = await generatePairingCode(userId);
      const claim1 = await request(app)
        .post("/api/v1/pairing/claim")
        .send({ code: first.code, deviceName: "Phone", deviceId: "dev-repair-push" });
      const auth = { Authorization: `Bearer ${claim1.body.token}` };
      await request(app).put("/api/v1/devices/me/push").set(auth).send(body).expect(200);
      const oldRows = await prisma.devicePush.count({ where: { userId } });

      const second = await generatePairingCode(userId);
      await request(app)
        .post("/api/v1/pairing/claim")
        .send({ code: second.code, deviceName: "Phone", deviceId: "dev-repair-push" })
        .expect(201);
      expect(await prisma.devicePush.count({ where: { userId } })).toBe(oldRows - 1);
    });

    it("on revoking the token in the settings", async () => {
      const pat = await pairedToken(userId, "dev-settings-revoke");
      await request(app)
        .put("/api/v1/devices/me/push")
        .set({ Authorization: `Bearer ${pat.plaintext}` })
        .send(body)
        .expect(200);
      await request(app)
        .delete(`/api/v1/settings/tokens/${pat.id}`)
        .set("Cookie", cookie)
        .expect(200);
      expect(await prisma.devicePush.findUnique({ where: { apiTokenId: pat.id } })).toBeNull();
    });
  });
});
