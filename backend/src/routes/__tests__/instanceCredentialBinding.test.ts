import request from "supertest";
import app from "../../index";
import { prisma } from "../../db";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";
import { encryptApiKey } from "../../utils/encryption";
import { ensureAdminSettingsRow } from "../../services/adminSettingsRow";
import { SMTP_CONFIG_ID } from "../admin/smtp";

/**
 * Sources review M1, instance side (2026-12-04): the admin's own keys — Immich,
 * PhotoPrism, Dawarich, the custom AI endpoint, WebDAV, SMTP — were entered for
 * one server. A save that points one at another address without typing the key
 * again would hand the stored key to that address on the next request, so it is
 * refused with CREDENTIALS_REENTRY_REQUIRED and nothing is written. Every write
 * path is covered: the external-services façade and each legacy admin page.
 */
describe("an instance key stays with its server (M1, admin side)", () => {
  let adminCookie: string;
  let adminId: string;
  let rowId: number;
  let adminBefore: Record<string, unknown>;
  let smtpBefore: Record<string, unknown> | null;

  const STORED = {
    globalImmichBaseUrl: "https://immich.example.com",
    globalImmichApiKey: encryptApiKey("stored-immich-key-123456"),
    globalPhotoprismBaseUrl: "https://photoprism.example.com",
    globalPhotoprismToken: encryptApiKey("stored-photoprism-token-1"),
    globalDawarichBaseUrl: "https://dawarich.example.com",
    globalDawarichApiKey: encryptApiKey("stored-dawarich-key-12345"),
    openaiCompatBaseUrl: "https://llm.example.com/v1",
    openaiCompatApiKey: encryptApiKey("stored-llm-key-123456789"),
    webdavUrl: "https://dav.example.com/remote.php/dav",
    webdavUsername: "backup",
    webdavPasswordEncrypted: encryptApiKey("stored-dav-password"),
  };
  const SMTP_STORED = {
    host: "smtp.example.com",
    port: 587,
    secure: false,
    username: "mailer",
    password: encryptApiKey("stored-smtp-password") ?? "",
    fromEmail: "noreply@example.com",
    fromName: "TravStats",
    enabled: true,
  };

  const putAdmin = (id: string, body: object) =>
    request(app).put(`/api/v1/admin/external-services/${id}`).set("Cookie", adminCookie).send(body);
  const adminRow = async (): Promise<Record<string, unknown>> =>
    (await prisma.adminSettings.findUniqueOrThrow({ where: { id: rowId } })) as unknown as Record<
      string,
      unknown
    >;

  beforeAll(async () => {
    await prisma.user.deleteMany({ where: { username: "m1InstanceAdmin" } });
    const admin = await prisma.user.create({
      data: {
        username: "m1InstanceAdmin",
        passwordHash: await hashPassword("password123"),
        isAdmin: true,
      },
    });
    adminId = admin.id;
    adminCookie = `auth_token=${generateToken(admin.id)}`;
    rowId = await ensureAdminSettingsRow();
    const row = await adminRow();
    adminBefore = Object.fromEntries(Object.keys(STORED).map((k) => [k, row[k] ?? null]));
    smtpBefore = (await prisma.smtpConfig.findUnique({
      where: { id: SMTP_CONFIG_ID },
    })) as unknown as Record<string, unknown> | null;
  });

  beforeEach(async () => {
    await prisma.adminSettings.update({ where: { id: rowId }, data: STORED });
    await prisma.smtpConfig.upsert({
      where: { id: SMTP_CONFIG_ID },
      create: { id: SMTP_CONFIG_ID, ...SMTP_STORED },
      update: SMTP_STORED,
    });
  });

  afterAll(async () => {
    await prisma.adminSettings.update({ where: { id: rowId }, data: adminBefore });
    if (smtpBefore) {
      await prisma.smtpConfig.update({ where: { id: SMTP_CONFIG_ID }, data: smtpBefore });
    } else {
      await prisma.smtpConfig.deleteMany({ where: { id: SMTP_CONFIG_ID } });
    }
    await prisma.user.deleteMany({ where: { id: adminId } });
  });

  describe("the external-services façade", () => {
    it.each([
      ["immich", "baseUrl", "globalImmichBaseUrl"],
      ["photoprism", "baseUrl", "globalPhotoprismBaseUrl"],
      ["dawarich", "baseUrl", "globalDawarichBaseUrl"],
      ["customLlm", "baseUrl", "openaiCompatBaseUrl"],
      ["webdav", "url", "webdavUrl"],
    ])(
      "%s: a new address without the key again is refused and changes nothing",
      async (id, field, column) => {
        const res = await putAdmin(id, { fields: { [field]: "https://elsewhere.example.org/" } });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe("CREDENTIALS_REENTRY_REQUIRED");
        expect((await adminRow())[column]).toBe(STORED[column as keyof typeof STORED]);
      }
    );

    it("webdav: a new login without the password again is refused", async () => {
      const res = await putAdmin("webdav", { fields: { username: "someone-else" } });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("CREDENTIALS_REENTRY_REQUIRED");
    });

    it("smtp: a new mail server without the password again is refused and changes nothing", async () => {
      const res = await putAdmin("smtp", { fields: { host: "smtp.attacker.example" } });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("CREDENTIALS_REENTRY_REQUIRED");
      const smtp = await prisma.smtpConfig.findUniqueOrThrow({ where: { id: SMTP_CONFIG_ID } });
      expect(smtp.host).toBe("smtp.example.com");
    });

    it("smtp: switching TLS off without the password again is refused", async () => {
      await prisma.smtpConfig.update({ where: { id: SMTP_CONFIG_ID }, data: { secure: true } });
      const res = await putAdmin("smtp", { fields: { secure: false } });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("CREDENTIALS_REENTRY_REQUIRED");
    });

    it("accepts a new address that brings its key, and a save that keeps the address", async () => {
      await putAdmin("immich", {
        fields: { baseUrl: "https://elsewhere.example.org", apiKey: "a-brand-new-key-1234567" },
      }).expect(200);
      expect((await adminRow()).globalImmichBaseUrl).toBe("https://elsewhere.example.org");
      await putAdmin("photoprism", {
        fields: { baseUrl: STORED.globalPhotoprismBaseUrl },
      }).expect(200);
    });
  });

  describe("the legacy admin pages", () => {
    it("PUT /admin/immich refuses a new address without the key, in the Immich kind vocabulary", async () => {
      const res = await request(app)
        .put("/api/v1/admin/immich")
        .set("Cookie", adminCookie)
        .send({ baseUrl: "https://elsewhere.example.org" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("CREDENTIALS_REENTRY_REQUIRED");
      expect(res.body.error).toBe("keyRequired");
      expect((await adminRow()).globalImmichBaseUrl).toBe(STORED.globalImmichBaseUrl);
    });

    it("POST /admin/immich/test does not spend the stored key on another address", async () => {
      const res = await request(app)
        .post("/api/v1/admin/immich/test")
        .set("Cookie", adminCookie)
        .send({ baseUrl: "https://elsewhere.example.org" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("CREDENTIALS_REENTRY_REQUIRED");
    });

    it("PUT /admin/dawarich and its test refuse a new address without the key", async () => {
      const put = await request(app)
        .put("/api/v1/admin/dawarich")
        .set("Cookie", adminCookie)
        .send({ baseUrl: "https://elsewhere.example.org" });
      expect(put.status).toBe(400);
      expect(put.body.code).toBe("CREDENTIALS_REENTRY_REQUIRED");
      const test = await request(app)
        .post("/api/v1/admin/dawarich/test")
        .set("Cookie", adminCookie)
        .send({ baseUrl: "https://elsewhere.example.org" });
      expect(test.status).toBe(400);
      expect(test.body.code).toBe("CREDENTIALS_REENTRY_REQUIRED");
    });

    it("PUT /admin/parser-settings refuses a new custom AI address without the key", async () => {
      const res = await request(app)
        .put("/api/v1/admin/parser-settings")
        .set("Cookie", adminCookie)
        .send({ openaiCompatBaseUrl: "https://llm.attacker.example/v1" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("CREDENTIALS_REENTRY_REQUIRED");
      expect((await adminRow()).openaiCompatBaseUrl).toBe(STORED.openaiCompatBaseUrl);
    });

    it("POST /admin/test-llm-provider does not spend the stored custom key on another address", async () => {
      const res = await request(app)
        .post("/api/v1/admin/test-llm-provider")
        .set("Cookie", adminCookie)
        .send({ kind: "custom", baseUrl: "https://llm.attacker.example/v1", apiKey: "****" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("CREDENTIALS_REENTRY_REQUIRED");
    });

    it("PUT /admin/webdav-settings refuses a new address without the password", async () => {
      const res = await request(app)
        .put("/api/v1/admin/webdav-settings")
        .set("Cookie", adminCookie)
        .send({ url: "https://dav.attacker.example/" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("CREDENTIALS_REENTRY_REQUIRED");
      expect((await adminRow()).webdavUrl).toBe(STORED.webdavUrl);
    });

    it("PUT /admin/smtp refuses a new mail server without the password", async () => {
      const res = await request(app)
        .put("/api/v1/admin/smtp")
        .set("Cookie", adminCookie)
        .send({ ...SMTP_STORED, password: undefined, host: "smtp.attacker.example" });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("CREDENTIALS_REENTRY_REQUIRED");
      const smtp = await prisma.smtpConfig.findUniqueOrThrow({ where: { id: SMTP_CONFIG_ID } });
      expect(smtp.host).toBe("smtp.example.com");
    });

    it("POST /admin/smtp/test does not spend the stored password without TLS", async () => {
      await prisma.smtpConfig.update({ where: { id: SMTP_CONFIG_ID }, data: { secure: true } });
      const res = await request(app)
        .post("/api/v1/admin/smtp/test")
        .set("Cookie", adminCookie)
        .send({ ...SMTP_STORED, password: undefined, secure: false });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ success: false, code: "CREDENTIALS_REENTRY_REQUIRED" });
    });

    it("POST /admin/smtp/test does not spend the stored password on another server", async () => {
      const res = await request(app)
        .post("/api/v1/admin/smtp/test")
        .set("Cookie", adminCookie)
        .send({ ...SMTP_STORED, password: undefined, host: "smtp.attacker.example" });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ success: false, code: "CREDENTIALS_REENTRY_REQUIRED" });
    });
  });
});
