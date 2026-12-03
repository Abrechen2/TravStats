/**
 * Route-level contract for the Dawarich settings endpoint, mirroring
 * `immichSettingsRoutes.test.ts`. The router assumes `authenticate` already
 * ran (its parent mounts it), so the harness injects `req.userId` and mounts
 * the sub-router directly.
 *
 * This file exists because the Dawarich settings router had no route-level
 * test at all, while carrying the same credential-binding rule as the Immich
 * one (AUD-087). An invariant asserted on one of two identical routers is an
 * invariant held by luck.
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

const userFindUnique = jest.fn<() => Promise<{ isAdmin: boolean } | null>>();

jest.mock("../db", () => ({
  prisma: {
    user: { findUnique: userFindUnique },
    userSettings: { findUnique: userSettingsFindUnique, upsert: userSettingsUpsert },
  },
}));

jest.mock("../utils/encryption", () => ({
  encryptApiKey: jest.fn((v: string | null) => (v === null ? null : `enc:${v}`)),
  decryptApiKey: jest.fn((v: string | null) =>
    typeof v === "string" ? v.replace(/^enc:/, "") : null
  ),
}));

const testDawarichConnection =
  jest.fn<typeof import("../services/dawarich/dawarichTester").testDawarichConnection>();
jest.mock("../services/dawarich/dawarichTester", () => ({ testDawarichConnection }));

const getDawarichConnection =
  jest.fn<typeof import("../services/dawarich/dawarichResolver").getDawarichConnection>();
jest.mock("../services/dawarich/dawarichResolver", () => ({ getDawarichConnection }));

import dawarichSettingsRouter from "../routes/settings/dawarich";
import { errorHandler } from "../middleware/errorHandler";

function makeApp(): express.Express {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as express.Request & { userId?: string }).userId = "u1";
    next();
  });
  app.use("/dawarich", dawarichSettingsRouter);
  app.use(errorHandler);
  return app;
}

const SHARED = {
  baseUrl: "https://dawarich.lan",
  apiKey: "instance-wide-secret",
  source: "global" as const,
  allowPrivate: true,
};

beforeEach(() => {
  jest.clearAllMocks();
  // An admin unless a test says otherwise (forgejo#411).
  userFindUnique.mockResolvedValue({ isAdmin: true });
  userSettingsFindUnique.mockResolvedValue(null);
  getDawarichConnection.mockResolvedValue({ ...SHARED, source: "user" });
});

describe("POST /settings/dawarich/test", () => {
  it("falls back to the stored connection when the body is empty", async () => {
    testDawarichConnection.mockResolvedValue({ success: true, message: "Connected" });

    const res = await request(makeApp()).post("/dawarich/test").send({});

    expect(res.status).toBe(200);
    expect(testDawarichConnection).toHaveBeenCalledWith(
      "https://dawarich.lan",
      "instance-wide-secret",
      expect.anything()
    );
  });

  it("returns 400 + kind=notConfigured when nothing resolves", async () => {
    getDawarichConnection.mockResolvedValue(null);

    const res = await request(makeApp()).post("/dawarich/test").send({});

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("notConfigured");
  });

  /**
   * AUD-087, the Dawarich half. The prior code filled a missing key from the
   * resolved connection whatever the target, so a normal signed-in user could
   * name their own server and have the instance-wide key posted to it.
   */
  describe("a shared key stays bound to the target it was configured for", () => {
    it("refuses to spend an admin-global key on a target the caller chose", async () => {
      getDawarichConnection.mockResolvedValue(SHARED);

      const res = await request(makeApp())
        .post("/dawarich/test")
        .send({ baseUrl: "https://attacker.example" });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("keyRequired");
      // The key must not leave the instance at all — a non-200 alone would
      // not establish that.
      expect(testDawarichConnection).not.toHaveBeenCalled();
    });

    it("still tests the shared connection at its OWN address", async () => {
      getDawarichConnection.mockResolvedValue(SHARED);
      testDawarichConnection.mockResolvedValue({ success: true, message: "Connected" });

      const res = await request(makeApp())
        .post("/dawarich/test")
        .send({ baseUrl: "https://dawarich.lan/" });

      expect(res.status).toBe(200);
      expect(testDawarichConnection).toHaveBeenCalledWith(
        "https://dawarich.lan",
        "instance-wide-secret",
        expect.anything()
      );
    });

    it("allows a different target once the caller supplies their own key", async () => {
      getDawarichConnection.mockResolvedValue(SHARED);
      testDawarichConnection.mockResolvedValue({ success: true, message: "Connected" });

      const res = await request(makeApp())
        .post("/dawarich/test")
        .send({ baseUrl: "https://mine.example", apiKey: "my-own-key" });

      expect(res.status).toBe(200);
      expect(testDawarichConnection).toHaveBeenCalledWith(
        "https://mine.example",
        "my-own-key",
        expect.anything()
      );
    });

    it("does not send the caller's OWN stored key to an address they name either", async () => {
      // A session or a leaked token must not turn the stored key into a readable one.
      getDawarichConnection.mockResolvedValue({ ...SHARED, source: "user" });

      const res = await request(makeApp())
        .post("/dawarich/test")
        .send({ baseUrl: "https://my-new-box.lan" });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("keyRequired");
      expect(testDawarichConnection).not.toHaveBeenCalled();
    });

    it("refuses an https to http downgrade that keeps the stored key", async () => {
      userSettingsFindUnique.mockResolvedValue({
        dawarichBaseUrl: "https://photos.example.org",
        dawarichApiKey: "enc:k",
      });

      const res = await request(makeApp())
        .put("/dawarich")
        .send({ baseUrl: "http://photos.example.org" });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("CREDENTIALS_REENTRY_REQUIRED");
      expect(userSettingsUpsert).not.toHaveBeenCalled();
    });

    it("refuses a saved address change that keeps the stored key", async () => {
      userSettingsFindUnique.mockResolvedValue({
        dawarichBaseUrl: "https://old.example.org",
        dawarichApiKey: "enc:k",
      });

      const res = await request(makeApp())
        .put("/dawarich")
        .send({ baseUrl: "https://new.example.org" });

      expect(res.status).toBe(400);
      expect(res.body.code).toBe("CREDENTIALS_REENTRY_REQUIRED");
      expect(userSettingsUpsert).not.toHaveBeenCalled();
    });

    it("rejects a malformed target with invalidUrl rather than keyRequired", async () => {
      getDawarichConnection.mockResolvedValue(SHARED);

      const res = await request(makeApp()).post("/dawarich/test").send({ baseUrl: "not-a-url" });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("invalidUrl");
      expect(testDawarichConnection).not.toHaveBeenCalled();
    });
  });
});

describe("an ordinary account may not point its own Dawarich at a private host (forgejo#411)", () => {
  beforeEach(() => {
    userFindUnique.mockResolvedValue({ isAdmin: false });
  });

  it("refuses a private URL on save with invalidUrl + PRIVATE_TARGET", async () => {
    const res = await request(makeApp())
      .put("/dawarich")
      .send({ baseUrl: "http://192.168.1.20:3000" });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: "invalidUrl", code: "PRIVATE_TARGET" });
    expect(userSettingsUpsert).not.toHaveBeenCalled();
  });

  it("refuses a private URL it names on /test", async () => {
    const { testDawarichConnection: realTester } = jest.requireActual<
      typeof import("../services/dawarich/dawarichTester")
    >("../services/dawarich/dawarichTester");
    testDawarichConnection.mockImplementation(realTester);

    const res = await request(makeApp())
      .post("/dawarich/test")
      .send({ baseUrl: "http://127.0.0.1:3000", apiKey: "k" });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ success: false, kind: "invalidUrl", code: "PRIVATE_TARGET" });
  });

  it("an admin may save a private URL", async () => {
    userFindUnique.mockResolvedValue({ isAdmin: true });
    const res = await request(makeApp())
      .put("/dawarich")
      .send({ baseUrl: "http://192.168.1.20:3000" });
    expect(res.status).toBe(200);
  });
});
