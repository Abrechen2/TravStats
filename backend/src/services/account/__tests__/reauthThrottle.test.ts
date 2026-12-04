import { prisma } from "../../../db";
import { hashPassword } from "../../../utils/password";
import { encryptSecret, generateSecret } from "../../twoFactor/totpService";
import { LOGIN_LOCK_THRESHOLD } from "../../auth/loginThrottle";
import { requirePasswordReauth } from "../reauthPassword";
import { verifyReauthAssertion } from "../../webauthn/reauth";

jest.mock("../../webauthn/rpConfig", () => ({
  resolveRpConfig: jest.fn(async () => ({
    rpId: "example.test",
    origins: ["https://example.test"],
  })),
}));

/**
 * A stolen session must not be able to guess the password, the second-factor
 * code or a passkey assertion at the speed of the route: failed
 * re-authentications are counted per account inside the check, so every route
 * that calls it is covered (account export, recovery-key reveal, passkey
 * registration, backup restore, account deletion).
 */
const PASSWORD = "correct-horse-battery";
let userId: string;
let twoFactorId: string;

async function refusal(run: () => Promise<void>) {
  try {
    await run();
  } catch (error) {
    const e = error as { statusCode?: number; code?: string; extra?: Record<string, unknown> };
    return { status: e.statusCode, code: e.code, extra: e.extra };
  }
  return null;
}

async function wipe(): Promise<void> {
  await prisma.loginThrottle.deleteMany({
    where: { usernameKey: { in: [`r:${userId}`, `r:${twoFactorId}`] } },
  });
}

beforeAll(async () => {
  await prisma.user.deleteMany({
    where: { username: { in: ["reauthThrottle", "reauthThrottle2fa"] } },
  });
  const passwordHash = await hashPassword(PASSWORD);
  userId = (await prisma.user.create({ data: { username: "reauthThrottle", passwordHash } })).id;
  twoFactorId = (
    await prisma.user.create({
      data: {
        username: "reauthThrottle2fa",
        passwordHash,
        twoFactorEnabledAt: new Date(),
        twoFactorSecret: encryptSecret(generateSecret()),
      },
    })
  ).id;
});
beforeEach(wipe);
afterAll(async () => {
  await wipe();
  await prisma.user.deleteMany({ where: { id: { in: [userId, twoFactorId] } } });
});

describe("failed re-authentications are throttled per account", () => {
  it("locks the password check after repeated wrong passwords, even for the right one", async () => {
    for (let i = 0; i < LOGIN_LOCK_THRESHOLD; i++) {
      const r = await refusal(() => requirePasswordReauth(userId, { password: `wrong-${i}` }));
      expect(r?.code).toBe("REAUTH_PASSWORD_INCORRECT");
    }
    const locked = await refusal(() => requirePasswordReauth(userId, { password: PASSWORD }));
    expect(locked?.status).toBe(429);
    expect(locked?.code).toBe("REAUTH_THROTTLED");
    expect(locked?.extra?.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("a correct password ends the streak", async () => {
    for (let i = 0; i < LOGIN_LOCK_THRESHOLD - 1; i++) {
      await refusal(() => requirePasswordReauth(userId, { password: "nope" }));
    }
    await expect(requirePasswordReauth(userId, { password: PASSWORD })).resolves.toBeUndefined();
    for (let i = 0; i < LOGIN_LOCK_THRESHOLD - 1; i++) {
      await refusal(() => requirePasswordReauth(userId, { password: "nope" }));
    }
    await expect(requirePasswordReauth(userId, { password: PASSWORD })).resolves.toBeUndefined();
  });

  it("counts wrong second-factor codes the same way", async () => {
    for (let i = 0; i < LOGIN_LOCK_THRESHOLD; i++) {
      const r = await refusal(() =>
        requirePasswordReauth(twoFactorId, { password: PASSWORD, code: "000000" })
      );
      expect(r?.code).toBe("REAUTH_SECOND_FACTOR_INVALID");
    }
    const locked = await refusal(() =>
      requirePasswordReauth(twoFactorId, { password: PASSWORD, code: "000000" })
    );
    expect(locked?.code).toBe("REAUTH_THROTTLED");
  });

  it("counts refused passkey assertions in the same per-account counter", async () => {
    for (let i = 0; i < LOGIN_LOCK_THRESHOLD; i++) {
      const r = await refusal(() => verifyReauthAssertion(userId, { id: "unknown" }));
      expect(r?.code).toBe("DELETE_PASSKEY_INVALID");
    }
    const locked = await refusal(() => verifyReauthAssertion(userId, { id: "unknown" }));
    expect(locked?.code).toBe("REAUTH_THROTTLED");
    // The password route of the same account is locked by the same counter.
    const viaPassword = await refusal(() => requirePasswordReauth(userId, { password: PASSWORD }));
    expect(viaPassword?.code).toBe("REAUTH_THROTTLED");
  });

  it("does not lock another account", async () => {
    for (let i = 0; i < LOGIN_LOCK_THRESHOLD; i++) {
      await refusal(() => requirePasswordReauth(userId, { password: "nope" }));
    }
    await expect(
      requirePasswordReauth(twoFactorId, { password: PASSWORD }).catch((e) => e.code)
    ).resolves.toBe("REAUTH_SECOND_FACTOR_REQUIRED");
  });
});
