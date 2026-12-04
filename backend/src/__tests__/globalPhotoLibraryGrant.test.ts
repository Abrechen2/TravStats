import request from "supertest";
import app from "../index";
import { ensureAdminSettingsRow } from "../services/adminSettingsRow";
import { encryptApiKey } from "../utils/encryption";
import { prisma } from "../db";
import { hashPassword } from "../utils/password";
import { generateToken } from "../utils/jwt";
import { loadPeriodAssets } from "../services/tripPhotoLinks/periods";
import { directSearch, NotConfigured } from "../services/photoLinking/matcher";

/**
 * Sources review M4 (2026-12-04): the admin's instance-wide Immich/PhotoPrism
 * connection was the photo library of every account without its own. An
 * ordinary account now reaches it only when the admin granted it
 * (`allowGlobalPhotoLibrary`). Every path below resolves through the shared
 * resolvers; each case asserts what an ungranted account gets on that path,
 * and would see the admin's library (an upstream call) without the gate.
 */
describe("the admin's photo library needs a per-account grant (M4)", () => {
  const ids: string[] = [];
  let strangerId: string;
  let strangerCookie: string;
  let tripId: string;
  let linkId: string;
  let adminBefore: Record<string, unknown> | null = null;
  const assetId = "11111111-2222-4333-8444-555555555555";

  beforeAll(async () => {
    await prisma.user.deleteMany({ where: { username: { in: ["m4Stranger"] } } });
    const stranger = await prisma.user.create({
      data: { username: "m4Stranger", passwordHash: await hashPassword("password123") },
    });
    strangerId = stranger.id;
    ids.push(stranger.id);
    strangerCookie = `auth_token=${generateToken(stranger.id)}`;
    const trip = await prisma.trip.create({
      data: { userId: stranger.id, name: "M4 trip", startDate: new Date("2026-01-01") },
      select: { id: true },
    });
    tripId = trip.id;
    // A link stored while the account still had the library (or forged): it must not
    // stream the admin's photos once the account has no grant.
    const link = await prisma.tripImmichAlbum.create({
      data: { tripId, immichAlbumId: "album-1", albumName: "Admin album" },
      select: { id: true },
    });
    linkId = link.id;

    const rowId = await ensureAdminSettingsRow();
    adminBefore = (await prisma.adminSettings.findUniqueOrThrow({
      where: { id: rowId },
      select: {
        globalImmichBaseUrl: true,
        globalImmichApiKey: true,
        globalPhotoprismBaseUrl: true,
        globalPhotoprismToken: true,
      },
    })) as Record<string, unknown>;
    await prisma.adminSettings.update({
      where: { id: rowId },
      data: {
        globalImmichBaseUrl: "http://immich.invalid",
        globalImmichApiKey: encryptApiKey("instance-immich-key"),
        globalPhotoprismBaseUrl: "http://photoprism.invalid",
        globalPhotoprismToken: encryptApiKey("instance-photoprism-token"),
      },
    });
  });

  afterAll(async () => {
    await prisma.trip.deleteMany({ where: { userId: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
    if (adminBefore) {
      await prisma.adminSettings.update({
        where: { id: await ensureAdminSettingsRow() },
        data: adminBefore,
      });
    }
  });

  it("the asset proxy refuses a stored link with notConfigured instead of streaming the admin's photo", async () => {
    const res = await request(app)
      .get(`/api/v1/trips/${tripId}/immich/albums/${linkId}/assets/${assetId}/file`)
      .set("Cookie", strangerCookie);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("notConfigured");
  });

  it("the album list answers notConfigured instead of listing the admin's albums", async () => {
    const res = await request(app)
      .get(`/api/v1/trips/${tripId}/immich/albums`)
      .set("Cookie", strangerCookie);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("notConfigured");
  });

  it("the date search finds no library to search, for either source", async () => {
    const days = { from: "2026-01-01", until: "2026-01-03" };
    const zones = { start: "UTC", end: "UTC" };
    await expect(loadPeriodAssets(strangerId, "immich", days, zones)).resolves.toBeNull();
    await expect(loadPeriodAssets(strangerId, "photoprism", days, zones)).resolves.toBeNull();
  });

  it("the auto-link window search reports notConfigured instead of reading the admin's library", async () => {
    const window = { start: new Date("2026-01-01"), end: new Date("2026-01-02") };
    await expect(directSearch(strangerId)("immich", window)).rejects.toBeInstanceOf(NotConfigured);
    await expect(directSearch(strangerId)("photoprism", window)).rejects.toBeInstanceOf(
      NotConfigured
    );
  });

  it("the account's settings say no library is connected", async () => {
    const res = await request(app).get("/api/v1/settings/immich").set("Cookie", strangerCookie);
    expect(res.status).toBe(200);
    expect(res.body.hasAccess).toBe(false);
  });

  it("the account's service list says the photo connections serve nothing, not the instance", async () => {
    const res = await request(app)
      .get("/api/v1/settings/external-services")
      .set("Cookie", strangerCookie);
    expect(res.status).toBe(200);
    const sourceOf = (id: string) =>
      res.body.connections.find((s: { id: string }) => s.id === id)?.effectiveSource;
    expect(sourceOf("immich")).toBe("none");
    expect(sourceOf("photoprism")).toBe("none");
  });

  it("an admin's grant lends the library again (positive control)", async () => {
    await prisma.user.update({
      where: { id: strangerId },
      data: { allowGlobalPhotoLibrary: true },
    });
    try {
      const res = await request(app).get("/api/v1/settings/immich").set("Cookie", strangerCookie);
      expect(res.body.hasAccess).toBe(true);
    } finally {
      await prisma.user.update({
        where: { id: strangerId },
        data: { allowGlobalPhotoLibrary: false },
      });
    }
  });
});

describe("the admin lends the photo library per account (PUT /admin/users/:id/photo-library)", () => {
  const ids: string[] = [];
  let adminCookie: string;
  let userCookie: string;
  let userId: string;

  beforeAll(async () => {
    await prisma.user.deleteMany({ where: { username: { in: ["m4Admin", "m4Member"] } } });
    const admin = await prisma.user.create({
      data: { username: "m4Admin", passwordHash: await hashPassword("password123"), isAdmin: true },
    });
    const member = await prisma.user.create({
      data: { username: "m4Member", passwordHash: await hashPassword("password123") },
    });
    ids.push(admin.id, member.id);
    userId = member.id;
    adminCookie = `auth_token=${generateToken(admin.id)}`;
    userCookie = `auth_token=${generateToken(member.id)}`;
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: ids } } });
  });

  it("starts an account without the grant and lists the flag for the admin", async () => {
    const res = await request(app).get("/api/v1/admin/users").set("Cookie", adminCookie);
    expect(res.status).toBe(200);
    const row = res.body.users.find((u: { id: string }) => u.id === userId);
    expect(row.allowGlobalPhotoLibrary).toBe(false);
  });

  it("stores the admin's grant and its withdrawal", async () => {
    const on = await request(app)
      .put(`/api/v1/admin/users/${userId}/photo-library`)
      .set("Cookie", adminCookie)
      .send({ allowed: true });
    expect(on.status).toBe(200);
    expect(on.body.user.allowGlobalPhotoLibrary).toBe(true);
    const off = await request(app)
      .put(`/api/v1/admin/users/${userId}/photo-library`)
      .set("Cookie", adminCookie)
      .send({ allowed: false });
    expect(off.body.user.allowGlobalPhotoLibrary).toBe(false);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(row.allowGlobalPhotoLibrary).toBe(false);
  });

  it("refuses an ordinary account granting itself the library", async () => {
    const res = await request(app)
      .put(`/api/v1/admin/users/${userId}/photo-library`)
      .set("Cookie", userCookie)
      .send({ allowed: true });
    expect(res.status).toBe(403);
    const row = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(row.allowGlobalPhotoLibrary).toBe(false);
  });

  it("answers 404 for an unknown account and 400 for a body without a boolean", async () => {
    await request(app)
      .put("/api/v1/admin/users/00000000-0000-4000-8000-000000000000/photo-library")
      .set("Cookie", adminCookie)
      .send({ allowed: true })
      .expect(404);
    await request(app)
      .put(`/api/v1/admin/users/${userId}/photo-library`)
      .set("Cookie", adminCookie)
      .send({ allowed: "yes" })
      .expect(400);
  });
});
