/**
 * Route-level contract for the Immich settings endpoints. The routers assume
 * `authenticate` already ran (their parents mount it), so the harness injects
 * `req.userId` and mounts the sub-router directly.
 */
import { describe, it, expect, jest, beforeEach } from "@jest/globals";
import express from "express";
import request from "supertest";

const userSettingsFindUnique =
  jest.fn<
    (
      args: import("../prisma").Prisma.UserSettingsFindUniqueArgs
    ) => Promise<Partial<import("../generated/prisma/client").UserSettings> | null>
  >();
const userSettingsUpsert =
  jest.fn<
    (
      args: import("../prisma").Prisma.UserSettingsUpsertArgs
    ) => Promise<Partial<import("../generated/prisma/client").UserSettings>>
  >();
const adminSettingsFindFirst =
  jest.fn<
    (
      args: import("../prisma").Prisma.AdminSettingsFindFirstArgs
    ) => Promise<Partial<import("../generated/prisma/client").AdminSettings> | null>
  >();
const adminSettingsUpdate =
  jest.fn<
    (
      args: import("../prisma").Prisma.AdminSettingsUpdateArgs
    ) => Promise<Partial<import("../generated/prisma/client").AdminSettings>>
  >();
const adminSettingsCreate =
  jest.fn<
    (
      args: import("../prisma").Prisma.AdminSettingsCreateArgs
    ) => Promise<Partial<import("../generated/prisma/client").AdminSettings>>
  >();

const userFindUnique = jest.fn<() => Promise<{ isAdmin: boolean } | null>>();

jest.mock("../db", () => ({
  prisma: {
    user: { findUnique: userFindUnique },
    userSettings: { findUnique: userSettingsFindUnique, upsert: userSettingsUpsert },
    adminSettings: {
      findFirst: adminSettingsFindFirst,
      update: adminSettingsUpdate,
      create: adminSettingsCreate,
    },
  },
}));

jest.mock("../utils/encryption", () => ({
  encryptApiKey: jest.fn((v: string | null) => (v === null ? null : `enc:${v}`)),
  decryptApiKey: jest.fn((v: string | null) =>
    typeof v === "string" ? v.replace(/^enc:/, "") : null
  ),
}));

const testImmichConnection =
  jest.fn<typeof import("../services/immich/immichTester").testImmichConnection>();
jest.mock("../services/immich/immichTester", () => ({ testImmichConnection }));

const getImmichConnection =
  jest.fn<typeof import("../services/immich/immichResolver").getImmichConnection>();
jest.mock("../services/immich/immichResolver", () => ({ getImmichConnection }));

import immichSettingsRouter from "../routes/settings/immich";
import immichAdminRouter from "../routes/admin/immich";
import { errorHandler } from "../middleware/errorHandler";

function makeApp(router: express.Router): express.Express {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { userId?: string }).userId = "u1";
    next();
  });
  app.use("/immich", router);
  app.use(errorHandler);
  return app;
}

beforeEach(() => {
  jest.clearAllMocks();
  // The caller is an admin unless a test says otherwise, so the LAN URLs the
  // older cases use stay reachable (forgejo#411).
  userFindUnique.mockResolvedValue({ isAdmin: true });
  getImmichConnection.mockResolvedValue({
    baseUrl: "https://immich.lan",
    apiKey: "k",
    source: "user" as const,
    allowPrivate: true,
  });
});

describe("GET /settings/immich", () => {
  it("returns hasKey but never the key itself", async () => {
    userSettingsFindUnique.mockResolvedValue({
      immichBaseUrl: "https://immich.lan",
      immichApiKey: "enc:super-secret",
      // A stored "import" from before settings v3 S6 no longer decides.
      immichDefaultMode: "import",
    });

    const res = await request(makeApp(immichSettingsRouter)).get("/immich");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      baseUrl: "https://immich.lan",
      hasKey: true,
      defaultMode: "link",
      source: "user" as const,
      isShared: false,
      hasAccess: true,
    });
    expect(JSON.stringify(res.body)).not.toContain("super-secret");
  });

  it("reports an unconfigured user with defaults", async () => {
    userSettingsFindUnique.mockResolvedValue(null);
    getImmichConnection.mockResolvedValue(null);

    const res = await request(makeApp(immichSettingsRouter)).get("/immich");
    expect(res.body).toEqual({
      baseUrl: null,
      hasKey: false,
      defaultMode: "link",
      source: null,
      isShared: false,
      hasAccess: false,
    });
  });
});

describe("PUT /settings/immich", () => {
  it("normalises the URL, encrypts the key and upserts; a sent defaultMode is accepted and ignored", async () => {
    userSettingsFindUnique.mockResolvedValue({
      immichBaseUrl: "https://immich.lan",
      immichApiKey: "enc:k",
    });

    const res = await request(makeApp(immichSettingsRouter))
      .put("/immich")
      .send({ baseUrl: "https://immich.lan/", apiKey: "k", defaultMode: "import" });

    expect(res.status).toBe(200);
    expect(userSettingsUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: "u1" },
        update: {
          immichBaseUrl: "https://immich.lan",
          immichApiKey: "enc:k",
        },
      })
    );
  });

  it("clears the key when apiKey is explicitly null", async () => {
    userSettingsFindUnique.mockResolvedValue(null);
    await request(makeApp(immichSettingsRouter)).put("/immich").send({ apiKey: null });

    expect(userSettingsUpsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { immichApiKey: null } })
    );
  });

  it("rejects a non-http base URL with 400", async () => {
    const res = await request(makeApp(immichSettingsRouter))
      .put("/immich")
      .send({ baseUrl: "file:///etc/passwd" });

    expect(res.status).toBe(400);
    expect(userSettingsUpsert).not.toHaveBeenCalled();
  });

  it("rejects an unknown field with 400 (strict schema)", async () => {
    const res = await request(makeApp(immichSettingsRouter))
      .put("/immich")
      .send({ immichApiKey: "sneaky" });
    expect(res.status).toBe(400);
  });
});

describe("POST /settings/immich/test", () => {
  it("tests the ad-hoc pair from the body", async () => {
    testImmichConnection.mockResolvedValue({ success: true, message: "Connected to Immich" });

    const res = await request(makeApp(immichSettingsRouter))
      .post("/immich/test")
      .send({ baseUrl: "https://new.lan", apiKey: "new-key" });

    expect(res.status).toBe(200);
    expect(testImmichConnection).toHaveBeenCalledWith(
      "https://new.lan",
      "new-key",
      expect.anything()
    );
  });

  it("falls back to the stored connection when the body is empty", async () => {
    testImmichConnection.mockResolvedValue({ success: true, message: "Connected to Immich" });

    await request(makeApp(immichSettingsRouter)).post("/immich/test").send({});
    expect(testImmichConnection).toHaveBeenCalledWith("https://immich.lan", "k", expect.anything());
  });

  it("falls back when the card sends an empty-string baseUrl (admin-provided connection)", async () => {
    // The real UI always sends baseUrl; with an admin-global connection the
    // user's own field is "". That must resolve the shared connection, NOT 400.
    testImmichConnection.mockResolvedValue({ success: true, message: "Connected to Immich" });

    const res = await request(makeApp(immichSettingsRouter))
      .post("/immich/test")
      .send({ baseUrl: "" });

    expect(res.status).toBe(200);
    expect(testImmichConnection).toHaveBeenCalledWith("https://immich.lan", "k", expect.anything());
  });

  it("falls back when both baseUrl and apiKey are empty strings", async () => {
    testImmichConnection.mockResolvedValue({ success: true, message: "Connected to Immich" });

    const res = await request(makeApp(immichSettingsRouter))
      .post("/immich/test")
      .send({ baseUrl: "", apiKey: "" });

    expect(res.status).toBe(200);
    expect(testImmichConnection).toHaveBeenCalledWith("https://immich.lan", "k", expect.anything());
  });

  it("returns 400 + kind=notConfigured when nothing is configured and nothing was sent", async () => {
    getImmichConnection.mockResolvedValue(null);
    const res = await request(makeApp(immichSettingsRouter)).post("/immich/test").send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("notConfigured");
  });

  it("returns 400 + kind=notConfigured on empty strings when nothing is resolved", async () => {
    getImmichConnection.mockResolvedValue(null);
    const res = await request(makeApp(immichSettingsRouter))
      .post("/immich/test")
      .send({ baseUrl: "", apiKey: "" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("notConfigured");
  });

  it("uses an explicitly supplied pair over the stored connection", async () => {
    testImmichConnection.mockResolvedValue({ success: true, message: "Connected to Immich" });

    await request(makeApp(immichSettingsRouter))
      .post("/immich/test")
      .send({ baseUrl: "https://new.lan", apiKey: "new-key" });

    expect(testImmichConnection).toHaveBeenCalledWith(
      "https://new.lan",
      "new-key",
      expect.anything()
    );
  });

  /**
   * AUD-087. A shared key — admin-global — is one the caller has never
   * seen. Before this binding, naming your own server and omitting the key had
   * the instance-wide credential delivered to it, with no admin right and no
   * knowledge of the key needed.
   */
  describe("a shared key stays bound to the target it was configured for", () => {
    const shared = {
      baseUrl: "https://immich.lan",
      apiKey: "instance-wide-secret",
      source: "global" as const,
      allowPrivate: true,
    };

    it("refuses to spend an admin-global key on a target the caller chose", async () => {
      getImmichConnection.mockResolvedValue(shared);

      const res = await request(makeApp(immichSettingsRouter))
        .post("/immich/test")
        .send({ baseUrl: "https://attacker.example" });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("keyRequired");
      // The point of the finding: the key must not leave the instance at all,
      // so the outbound call is never made — a non-200 alone would not prove it.
      expect(testImmichConnection).not.toHaveBeenCalled();
    });

    it("still tests the shared connection at its OWN address", async () => {
      getImmichConnection.mockResolvedValue(shared);
      testImmichConnection.mockResolvedValue({ success: true, message: "Connected to Immich" });

      // Trailing slash: the comparison normalizes both sides, so a cosmetic
      // difference must not read as a different target.
      const res = await request(makeApp(immichSettingsRouter))
        .post("/immich/test")
        .send({ baseUrl: "https://immich.lan/" });

      expect(res.status).toBe(200);
      expect(testImmichConnection).toHaveBeenCalledWith(
        "https://immich.lan",
        "instance-wide-secret",
        expect.anything()
      );
    });

    it("allows a different target once the caller supplies their own key", async () => {
      getImmichConnection.mockResolvedValue(shared);
      testImmichConnection.mockResolvedValue({ success: true, message: "Connected to Immich" });

      const res = await request(makeApp(immichSettingsRouter))
        .post("/immich/test")
        .send({ baseUrl: "https://mine.example", apiKey: "my-own-key" });

      expect(res.status).toBe(200);
      expect(testImmichConnection).toHaveBeenCalledWith(
        "https://mine.example",
        "my-own-key",
        expect.anything()
      );
    });

    it("does not send the caller's OWN stored key to an address they name either", async () => {
      // A session or a leaked token must not turn the stored key into a readable one.
      getImmichConnection.mockResolvedValue({ ...shared, source: "user" });

      const res = await request(makeApp(immichSettingsRouter))
        .post("/immich/test")
        .send({ baseUrl: "https://my-new-box.lan" });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("keyRequired");
      expect(testImmichConnection).not.toHaveBeenCalled();
    });

    it("refuses an https to http downgrade that keeps the stored key", async () => {
      userSettingsFindUnique.mockResolvedValue({
        immichBaseUrl: "https://photos.example.org",
        immichApiKey: "enc:k",
      });

      const res = await request(makeApp(immichSettingsRouter))
        .put("/immich")
        .send({ baseUrl: "http://photos.example.org" });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("CREDENTIALS_REENTRY_REQUIRED");
      expect(userSettingsUpsert).not.toHaveBeenCalled();
    });

    it("refuses a saved address change that keeps the stored key", async () => {
      userSettingsFindUnique.mockResolvedValue({
        immichBaseUrl: "https://old.example.org",
        immichApiKey: "enc:k",
      });

      const res = await request(makeApp(immichSettingsRouter))
        .put("/immich")
        .send({ baseUrl: "https://new.example.org" });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("CREDENTIALS_REENTRY_REQUIRED");
      expect(userSettingsUpsert).not.toHaveBeenCalled();
    });

    it("rejects a malformed target with invalidUrl rather than keyRequired", async () => {
      getImmichConnection.mockResolvedValue(shared);

      const res = await request(makeApp(immichSettingsRouter))
        .post("/immich/test")
        .send({ baseUrl: "not-a-url" });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("invalidUrl");
      expect(testImmichConnection).not.toHaveBeenCalled();
    });
  });
});

describe("GET /admin/immich", () => {
  it("masks the stored global key", async () => {
    adminSettingsFindFirst.mockResolvedValue({
      id: 1,
      globalImmichBaseUrl: "https://immich.lan",
      globalImmichApiKey: "enc:abcdefghijkl",
    });

    const res = await request(makeApp(immichAdminRouter)).get("/immich");
    expect(res.body).toEqual({ baseUrl: "https://immich.lan", apiKey: "abcd****ijkl" });
  });
});

describe("PUT /admin/immich", () => {
  it("ignores a masked key round-trip instead of storing the mask", async () => {
    // Same address as stored: a key may only stay with the server it was entered for.
    adminSettingsFindFirst.mockResolvedValue({
      id: 1,
      globalImmichBaseUrl: "https://immich.lan",
      globalImmichApiKey: "enc:abcdefghijkl",
    });

    await request(makeApp(immichAdminRouter))
      .put("/immich")
      .send({ baseUrl: "https://immich.lan", apiKey: "abcd****ijkl" });

    expect(adminSettingsUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 1 },
        data: { globalImmichBaseUrl: "https://immich.lan" },
      })
    );
  });

  it("encrypts and stores a genuinely new API key", async () => {
    adminSettingsFindFirst
      .mockResolvedValueOnce({ id: 1, globalImmichApiKey: "enc:old-key" })
      .mockResolvedValueOnce({ id: 1, globalImmichApiKey: "enc:brand-new-key" });

    await request(makeApp(immichAdminRouter)).put("/immich").send({ apiKey: "brand-new-key" });

    expect(adminSettingsUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 1 },
        data: { globalImmichApiKey: "enc:brand-new-key" },
      })
    );
  });

  it("clears the stored key when apiKey is explicitly null", async () => {
    adminSettingsFindFirst
      .mockResolvedValueOnce({ id: 1, globalImmichApiKey: "enc:old-key" })
      .mockResolvedValueOnce({ id: 1, globalImmichApiKey: null });

    await request(makeApp(immichAdminRouter)).put("/immich").send({ apiKey: null });

    expect(adminSettingsUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 1 },
        data: { globalImmichApiKey: null },
      })
    );
  });

  it("leaves the stored key untouched when apiKey is omitted on the same address", async () => {
    adminSettingsFindFirst
      .mockResolvedValueOnce({
        id: 1,
        globalImmichBaseUrl: "https://immich.lan",
        globalImmichApiKey: "enc:existing-key",
      })
      .mockResolvedValueOnce({ id: 1, globalImmichApiKey: "enc:existing-key" });

    await request(makeApp(immichAdminRouter))
      .put("/immich")
      .send({ baseUrl: "https://immich.lan" });

    const call = adminSettingsUpdate.mock.calls[0][0];
    expect(call.where).toEqual({ id: 1 });
    expect(call.data).toHaveProperty("globalImmichBaseUrl", "https://immich.lan");
    expect(call.data).not.toHaveProperty("globalImmichApiKey");
  });
});

describe("POST /admin/immich/test", () => {
  it("returns 400 + kind=notConfigured when no global connection exists and nothing was sent", async () => {
    adminSettingsFindFirst.mockResolvedValue(null);
    const res = await request(makeApp(immichAdminRouter)).post("/immich/test").send({});
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("notConfigured");
  });

  it("falls back to the stored global connection on empty-string fields", async () => {
    adminSettingsFindFirst.mockResolvedValue({
      id: 1,
      globalImmichBaseUrl: "https://global.lan",
      globalImmichApiKey: "enc:global-key",
    });
    testImmichConnection.mockResolvedValue({ success: true, message: "Connected to Immich" });

    const res = await request(makeApp(immichAdminRouter))
      .post("/immich/test")
      .send({ baseUrl: "", apiKey: "" });

    expect(res.status).toBe(200);
    expect(testImmichConnection).toHaveBeenCalledWith(
      "https://global.lan",
      "global-key",
      expect.anything()
    );
  });
});

describe("an ordinary account may not point its own Immich at a private host (forgejo#411)", () => {
  beforeEach(() => {
    userFindUnique.mockResolvedValue({ isAdmin: false });
  });

  it.each([
    "http://192.168.1.10:2283",
    "http://127.0.0.1:2283",
    "http://169.254.169.254",
    "http://nas.local",
  ])("refuses %s on save with invalidUrl + PRIVATE_TARGET", async (baseUrl) => {
    const res = await request(makeApp(immichSettingsRouter)).put("/immich").send({ baseUrl });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: "invalidUrl", code: "PRIVATE_TARGET" });
    expect(userSettingsUpsert).not.toHaveBeenCalled();
  });

  it("refuses a private target it names on /test, before anything is sent", async () => {
    getImmichConnection.mockResolvedValue(null);
    const { testImmichConnection: realTester } = jest.requireActual<
      typeof import("../services/immich/immichTester")
    >("../services/immich/immichTester");
    testImmichConnection.mockImplementation(realTester);

    const res = await request(makeApp(immichSettingsRouter))
      .post("/immich/test")
      .send({ baseUrl: "http://10.0.0.5:2283", apiKey: "k" });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: false, kind: "invalidUrl", code: "PRIVATE_TARGET" });
    expect(testImmichConnection).toHaveBeenCalledWith("http://10.0.0.5:2283", "k", {
      allowPrivate: false,
    });
  });

  it("still saves a public address", async () => {
    userSettingsFindUnique.mockResolvedValue(null);
    const res = await request(makeApp(immichSettingsRouter))
      .put("/immich")
      .send({ baseUrl: "https://photos.example.com" });
    expect(res.status).toBe(200);
  });

  it("tests the admin-global connection with the LAN access it has", async () => {
    getImmichConnection.mockResolvedValue({
      baseUrl: "http://192.168.1.10:2283",
      apiKey: "g",
      source: "global",
      allowPrivate: true,
    });
    testImmichConnection.mockResolvedValue({ success: true, message: "ok" });
    await request(makeApp(immichSettingsRouter)).post("/immich/test").send({});
    expect(testImmichConnection).toHaveBeenCalledWith("http://192.168.1.10:2283", "g", {
      allowPrivate: true,
    });
  });
});

describe("an admin keeps LAN access for their own Immich (forgejo#411)", () => {
  it("saves a private address", async () => {
    userSettingsFindUnique.mockResolvedValue(null);
    const res = await request(makeApp(immichSettingsRouter))
      .put("/immich")
      .send({ baseUrl: "http://192.168.1.10:2283" });
    expect(res.status).toBe(200);
    expect(userSettingsUpsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: { immichBaseUrl: "http://192.168.1.10:2283" } })
    );
  });

  it("tests a private address it names", async () => {
    testImmichConnection.mockResolvedValue({ success: true, message: "ok" });
    await request(makeApp(immichSettingsRouter))
      .post("/immich/test")
      .send({ baseUrl: "http://192.168.1.10:2283", apiKey: "k" });
    expect(testImmichConnection).toHaveBeenCalledWith("http://192.168.1.10:2283", "k", {
      allowPrivate: true,
    });
  });
});
