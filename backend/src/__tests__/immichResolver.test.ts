import { describe, it, expect, jest, beforeEach } from "@jest/globals";

/** What the user configured — the fixture every case sets. */
const userSettingsRow =
  jest.fn<() => Promise<Partial<import("../generated/prisma/client").UserSettings> | null>>();
/** The direct `userSettings.findUnique` — served from the same fixture. */
const findUniqueUserSettings = jest.fn(async (..._args: unknown[]) => userSettingsRow());
const findFirstAdminSettings =
  jest.fn<() => Promise<Partial<import("../generated/prisma/client").AdminSettings> | null>>();

/**
 * The resolver reads the caller and their settings in ONE `user.findUnique`
 * (who the caller is matters since the 2026-09-17 review, finding A2: the
 * SHARED demo account resolves no connection at all). The fake builds that row
 * from `userSettingsRow`, so each case below still states only what the
 * user configured; `callerRow` says who they are — an ordinary account unless
 * a case says otherwise.
 */
let callerRow: {
  isDemo: boolean;
  username: string;
  isAdmin?: boolean;
  allowGlobalPhotoLibrary?: boolean;
} | null;
const findUniqueUser = jest.fn(async () =>
  callerRow ? { ...callerRow, settings: await userSettingsRow() } : null
);

jest.mock("../db", () => ({
  prisma: {
    userSettings: { findUnique: findUniqueUserSettings },
    adminSettings: { findFirst: findFirstAdminSettings },
    user: { findUnique: findUniqueUser },
  },
}));

jest.mock("../utils/encryption", () => ({
  // The resolver must call decryptApiKey — the fake strips a marker prefix.
  decryptApiKey: jest.fn((v: string | null | undefined) =>
    typeof v === "string" ? v.replace(/^enc:/, "") : null
  ),
}));

import { getImmichConnection, getImmichDefaultMode } from "../services/immich/immichResolver";

beforeEach(() => {
  jest.clearAllMocks();
  delete process.env.IMMICH_BASE_URL;
  delete process.env.IMMICH_API_KEY;
  callerRow = { isDemo: false, username: "someone" };
  userSettingsRow.mockResolvedValue(null);
  findFirstAdminSettings.mockResolvedValue(null);
});

// The external-services gate (forgejo#392) reads the admin policy first; what these cases
// pin is that the admin-GLOBAL Immich tier is never read.
const expectGlobalTierUntouched = (): void => {
  const globalReads = (findFirstAdminSettings.mock.calls as unknown as Array<[unknown]>).filter(
    ([arg]) => JSON.stringify(arg).includes("globalImmich")
  );
  expect(globalReads).toHaveLength(0);
};

describe("getImmichConnection priority", () => {
  it("prefers the user tier and decrypts the key", async () => {
    userSettingsRow.mockResolvedValue({
      immichBaseUrl: "https://user.lan/",
      immichApiKey: "enc:user-key",
    });
    findFirstAdminSettings.mockResolvedValue({
      globalImmichBaseUrl: "https://global.lan",
      globalImmichApiKey: "enc:global-key",
    });

    await expect(getImmichConnection("u1")).resolves.toEqual({
      baseUrl: "https://user.lan",
      apiKey: "user-key",
      source: "user",
      // An ordinary account: its own connection may not reach the LAN (forgejo#411).
      allowPrivate: false,
    });
  });

  it("falls through to global when the user tier has a URL but no key", async () => {
    callerRow = { isDemo: false, username: "someone", allowGlobalPhotoLibrary: true };
    userSettingsRow.mockResolvedValue({
      immichBaseUrl: "https://user.lan",
      immichApiKey: null,
    });
    findFirstAdminSettings.mockResolvedValue({
      globalImmichBaseUrl: "https://global.lan",
      globalImmichApiKey: "enc:global-key",
    });

    await expect(getImmichConnection("u1")).resolves.toMatchObject({
      baseUrl: "https://global.lan",
      source: "global",
    });
  });

  it("ignores IMMICH_* variables: with neither DB tier complete there is no connection", async () => {
    process.env.IMMICH_BASE_URL = "https://env.lan/";
    process.env.IMMICH_API_KEY = "env-key";

    await expect(getImmichConnection("u1")).resolves.toBeNull();
  });

  it("returns null when nothing is configured", async () => {
    await expect(getImmichConnection("u1")).resolves.toBeNull();
  });

  it("skips a tier whose key fails to decrypt", async () => {
    const { decryptApiKey } = jest.requireMock("../utils/encryption") as {
      decryptApiKey: jest.Mock;
    };
    decryptApiKey.mockReturnValueOnce(null); // user key is corrupt
    userSettingsRow.mockResolvedValue({
      immichBaseUrl: "https://user.lan",
      immichApiKey: "enc:broken",
    });
    process.env.IMMICH_BASE_URL = "https://env.lan";
    process.env.IMMICH_API_KEY = "env-key";

    await expect(getImmichConnection("u1")).resolves.toBeNull();
  });

  it("skips a tier whose base URL is unusable rather than throwing", async () => {
    userSettingsRow.mockResolvedValue({
      immichBaseUrl: "file:///etc/passwd",
      immichApiKey: "enc:user-key",
    });
    process.env.IMMICH_BASE_URL = "https://env.lan";
    process.env.IMMICH_API_KEY = "env-key";

    await expect(getImmichConnection("u1")).resolves.toBeNull();
  });

  it("ignores the user tier entirely when no userId is given", async () => {
    userSettingsRow.mockResolvedValue({
      immichBaseUrl: "https://user.lan",
      immichApiKey: "enc:user-key",
    });
    findFirstAdminSettings.mockResolvedValue({
      globalImmichBaseUrl: "https://global.lan",
      globalImmichApiKey: "enc:global-key",
    });

    await expect(getImmichConnection()).resolves.toMatchObject({ source: "global" });
    expect(findUniqueUser).not.toHaveBeenCalled();
  });

  it("resolves an ordinary user's own connection with a single read", async () => {
    // The demo check used to be a query of its own in front of the settings
    // read — two round trips on every Immich request, thumbnails included.
    userSettingsRow.mockResolvedValue({
      immichBaseUrl: "https://user.lan",
      immichApiKey: "enc:user-key",
    });

    await expect(getImmichConnection("u1")).resolves.toMatchObject({ source: "user" });
    expect(findUniqueUser).toHaveBeenCalledTimes(1);
    // The only other read is the account's own off-switch (forgejo#392 connectionGate).
    expect(findUniqueUserSettings).toHaveBeenCalledTimes(1);
    expect(findUniqueUserSettings).toHaveBeenCalledWith({
      where: { userId: "u1" },
      select: { externalServicePrefs: true },
    });
    expectGlobalTierUntouched();
  });

  it("resolves nothing for the shared demo account, not even the global tier", async () => {
    callerRow = { isDemo: true, username: "demo" };
    findFirstAdminSettings.mockResolvedValue({
      globalImmichBaseUrl: "https://global.lan",
      globalImmichApiKey: "enc:global-key",
    });

    await expect(getImmichConnection("demo-id")).resolves.toBeNull();
    expectGlobalTierUntouched();
  });

  it("resolves nothing for an unknown user id: nobody granted it the admin's library", async () => {
    callerRow = null;
    findFirstAdminSettings.mockResolvedValue({
      globalImmichBaseUrl: "https://global.lan",
      globalImmichApiKey: "enc:global-key",
    });

    await expect(getImmichConnection("gone")).resolves.toBeNull();
  });
});

describe("the admin's photo library is lent per account (sources review M4)", () => {
  beforeEach(() => {
    findFirstAdminSettings.mockResolvedValue({
      globalImmichBaseUrl: "https://global.lan",
      globalImmichApiKey: "enc:global-key",
    });
  });

  it("gives an ordinary account without the grant no connection, not the admin's library", async () => {
    callerRow = { isDemo: false, username: "stranger", allowGlobalPhotoLibrary: false };
    await expect(getImmichConnection("u1")).resolves.toBeNull();
    expectGlobalTierUntouched();
  });

  it("gives an ordinary account the admin's library once the admin granted it", async () => {
    callerRow = { isDemo: false, username: "family", allowGlobalPhotoLibrary: true };
    await expect(getImmichConnection("u1")).resolves.toMatchObject({ source: "global" });
  });

  it("always gives an admin account the instance library", async () => {
    callerRow = { isDemo: false, username: "boss", isAdmin: true, allowGlobalPhotoLibrary: false };
    await expect(getImmichConnection("u1")).resolves.toMatchObject({ source: "global" });
  });

  it("leaves an account's own connection alone without the grant", async () => {
    callerRow = { isDemo: false, username: "own", allowGlobalPhotoLibrary: false };
    userSettingsRow.mockResolvedValue({
      immichBaseUrl: "https://mine.example",
      immichApiKey: "enc:mine",
    });
    await expect(getImmichConnection("u1")).resolves.toMatchObject({ source: "user" });
  });
});

describe("getImmichDefaultMode", () => {
  // Fixed at "link" since settings v3 S6: a stored "import" no longer decides.
  it("is link whatever the account once stored, and never reads the settings row", async () => {
    userSettingsRow.mockResolvedValue({ immichDefaultMode: "import" });
    await expect(getImmichDefaultMode("u1")).resolves.toBe("link");
    expect(userSettingsRow).not.toHaveBeenCalled();
  });
});

describe("who may reach the LAN (forgejo#411)", () => {
  it("lets an admin's own connection and the global tier reach private hosts", async () => {
    callerRow = { isDemo: false, username: "boss", isAdmin: true };
    userSettingsRow.mockResolvedValue({
      immichBaseUrl: "http://192.168.1.10:2283",
      immichApiKey: "enc:k",
    });
    await expect(getImmichConnection("u1")).resolves.toMatchObject({
      source: "user",
      allowPrivate: true,
    });

    userSettingsRow.mockResolvedValue(null);
    findFirstAdminSettings.mockResolvedValue({
      globalImmichBaseUrl: "http://192.168.1.10:2283",
      globalImmichApiKey: "enc:g",
    });
    await expect(getImmichConnection("u1")).resolves.toMatchObject({
      source: "global",
      allowPrivate: true,
    });
  });

  it("keeps an ordinary account's stored LAN URL as its own connection, marked unreachable", async () => {
    userSettingsRow.mockResolvedValue({
      immichBaseUrl: "http://192.168.1.10:2283",
      immichApiKey: "enc:k",
    });
    await expect(getImmichConnection("u1")).resolves.toMatchObject({
      source: "user",
      allowPrivate: false,
    });
  });
});
