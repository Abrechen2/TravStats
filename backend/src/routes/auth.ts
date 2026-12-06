import { Router, Request, Response, NextFunction } from "express";
import { revokeSessionToken } from "../utils/revokedSessions";
import { initialLocationProvider } from "../services/locationProvider/initialProvider";
import type { User } from "../prisma";
import { takeUserCountLock } from "../utils/userCountLock";
import crypto from "crypto";
import { prisma } from "../db";
import { hashPassword, comparePassword } from "../utils/password";
import {
  registerSchema,
  loginSchema,
  changePasswordSchema,
  deleteAccountSchema,
  deleteConfirmationMatches,
  isReservedUsername,
} from "../schemas/auth";
import { AppError } from "../middleware/errorHandler";
import { authLimiter } from "../middleware/rateLimit";
import {
  clearLoginFailures,
  loginLockRemainingSeconds,
  recordLoginFailure,
  throttleKey,
} from "../services/auth/loginThrottle";
import { verifyReauthAssertion } from "../services/webauthn/reauth";
import { removeAccount } from "../services/account/removeAccount";
import { decryptSecret, verifyCode } from "../services/twoFactor/totpService";
import { consumeRecoveryCode } from "../services/twoFactor/recoveryCodeService";
import {
  authenticate,
  requireBrowserSession,
  requireWriteScope,
  AuthRequest,
} from "../middleware/auth";
import { rejectDemo } from "../middleware/demoGuard";
import { isSharedDemoAccount } from "../utils/sharedDemo";
import { getInstanceSettings } from "../services/instanceSettingsService";
import logger from "../utils/logger";
import { stampWhatsNewSeen } from "../services/whatsNewStamp";
import { appVersion } from "../utils/version";
import { rotateCredentials } from "../services/revokeUserApiTokens";
import {
  getAuthCookieOptions,
  getCookieSecure,
  issueAuthCookie,
  issuePasswordChangeChallenge,
} from "../utils/session";

const router = Router();

// Dummy bcrypt hash used to prevent timing oracle on login (constant-time for unknown users)
const DUMMY_BCRYPT_HASH = "$2b$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ012";

// Cookie shaping and session issuance moved to utils/session.ts so that EVERY
// route minting `auth_token` passes the same deactivation check (Forgejo #31).
// Re-exported here because passkeys.ts, twoFactor.ts and setup.ts import it
// from this module.
export { getAuthCookieOptions };

// Register
router.post("/register", authLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Validate required fields
    const { username, password } = registerSchema.parse(req.body);
    const rawToken = req.body.invitationToken;
    const invitationToken =
      typeof rawToken === "string" && rawToken.length <= 128 ? rawToken : undefined;

    // A name the system already means — see `RESERVED_USERNAMES`.
    //
    // This is a route check rather than a `.refine()` on `registerSchema`
    // because a ZodError body carries `details[].message` and no `code`, and
    // `RegisterPage.tsx` renders `details[0].message` verbatim: a refine would
    // print English prose into a German page, which is the failure the code
    // union exists to end (forgejo#88 finding 3). The predicate itself stays
    // in `schemas/auth.ts`, so both entry points ask the same question.
    if (isReservedUsername(username)) {
      throw new AppError("This username is reserved by this instance", 400, "USERNAME_RESERVED");
    }

    // Check if user exists
    const existingUser = await prisma.user.findUnique({
      where: { username },
    });

    if (existingUser) {
      throw new AppError("Username already exists", 400);
    }

    // Instance policy is read out here on purpose: the value that races is the
    // user COUNT, and that is now read inside the transaction below.
    const { allowRegistration, maxUsers } = await getInstanceSettings();

    // Hash password before the transaction to keep the critical section short
    const passwordHash = await hashPassword(password);

    // Use a serializable transaction to prevent race conditions with
    // invitation tokens (double-use) and user limit enforcement.
    //
    // The COUNT belongs in here. It used to be read before the transaction
    // opened, and Serializable cannot protect a read it never saw: four
    // parallel registrations against an empty instance with maxUsers=1 each
    // read zero, each concluded "first user", and the instance ended up with
    // two administrators and a limit of one (audit finding AUD-004). Reading it
    // here means two racing registrations touch the same rows and one of them
    // loses, which is the outcome the isolation level exists to produce.
    const runRegistration = (): Promise<{ created: User; isFirstUser: boolean }> =>
      prisma.$transaction(
        async (tx) => {
          // Serialise the decision, do not merely hope the isolation level does.
          //
          // Measured on 2026-09-09 against a real PostgreSQL: four registrations
          // racing on an empty instance ALL read zero inside their own Serializable
          // transactions, and two of them committed as admin. An isolated probe with
          // longer-running transactions DID produce one winner and three P2034s — so
          // the protection is real, but it depends on how the transactions happen to
          // overlap, and "usually aborts" is not a property to hand the bootstrap
          // administrator of an instance (audit finding AUD-004).
          //
          // The advisory lock makes it exact and cheap: it is held to the end of THIS
          // transaction, so between the count and the insert no other registration
          // can slip in. It costs one round trip on a path that runs a handful of
          // times in an instance's whole life.
          await takeUserCountLock(tx);

          const userCount = await tx.user.count();
          const isFirstUser = userCount === 0;

          // Enforce MAX_USERS hard limit regardless of registration mode
          if (!isFirstUser && userCount >= maxUsers) {
            throw new AppError("User limit reached", 409);
          }

          // Validate registration is allowed
          if (!isFirstUser && !allowRegistration && !invitationToken) {
            throw new AppError("Registration is disabled. Please use an invitation link.", 403);
          }

          // Validate invitation token if provided
          let invitedBy: string | undefined;
          let invitationEmail: string | undefined;
          if (invitationToken) {
            const invitation = await tx.invitation.findUnique({
              where: { token: invitationToken },
            });

            if (!invitation) {
              throw new AppError("Invalid invitation token", 400);
            }

            if (invitation.usedAt) {
              throw new AppError("Invitation token already used", 400);
            }

            if (invitation.expiresAt < new Date()) {
              throw new AppError("Invitation token has expired", 400);
            }

            invitedBy = invitation.createdBy;
            invitationEmail = invitation.email ?? undefined;
          }

          // Create user (first user becomes admin)
          const created = await tx.user.create({
            data: {
              username,
              passwordHash,
              isAdmin: isFirstUser,
              readinessAckVersion: appVersion,
              invitedBy,
              notificationEmail: invitationEmail,
            },
          });

          // Nothing is "new" to an account created a moment ago — see whatsNewStamp.
          await stampWhatsNewSeen(tx, created.id);
          // TravTrack where it is on, else nothing (TravTrack plan T8).
          await initialLocationProvider(tx, created.id);

          // Mark invitation as used within the same transaction
          if (invitationToken) {
            await tx.invitation.update({
              where: { token: invitationToken },
              data: {
                usedAt: new Date(),
                usedBy: created.id,
              },
            });
          }

          return { created, isFirstUser };
        },
        {
          isolationLevel: "Serializable",
        }
      );

    // A serialization conflict here is the guard WORKING — two registrations
    // met on the same rows and one had to lose. The loser deserves the real
    // answer ("limit reached", or a session of their own if there was room
    // after all), not a 500, so the transaction is simply run again.
    let outcome: { created: User; isFirstUser: boolean } | undefined;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        outcome = await runRegistration();
        break;
      } catch (error) {
        const code = (error as { code?: string }).code;
        const retryable = code === "P2034" || code === "40001";
        if (!retryable || attempt === 3) throw error;
      }
    }
    const { created: user, isFirstUser } = outcome!;

    // HttpOnly cookie (XSS protection). Goes through issueAuthCookie like every
    // other session, even though a freshly registered account is active by
    // definition — a second door that skips the check is how #31 happened.
    issueAuthCookie(req, res, user);

    res.status(201).json({
      user: {
        id: user.id,
        username: user.username,
        isAdmin: user.isAdmin,
        // The SHARED demo account, not merely a row carrying `isDemo` — see
        // utils/sharedDemo.ts. The client hides the controls the server
        // refuses; sending the raw flag hid them from the preview's own
        // admin, alex and claude too (finding C1).
        isSharedDemo: isSharedDemoAccount(user),
        firstName: user.firstName,
        lastName: user.lastName,
      },
      message: isFirstUser
        ? "Welcome! You are the admin of this instance."
        : "Account created successfully",
    });
  } catch (error) {
    next(error);
  }
});

// Login
router.post("/login", authLimiter, async (req: Request, res: Response, next: NextFunction) => {
  try {
    const { username, password } = loginSchema.parse(req.body);

    const user = await prisma.user.findUnique({
      where: { username },
    });

    // Per-account backoff (forgejo#415 N3), keyed on the resolved account (or a
    // hash of an unknown name). Asked BEFORE bcrypt, for existing and unknown
    // names alike, so a locked account costs nothing and the answer does not
    // reveal whether it exists.
    const throttle = throttleKey(user, username);
    const lockSeconds = await loginLockRemainingSeconds(throttle);
    if (lockSeconds > 0) {
      logger.warn({ operation: "auth_login_locked", subject: throttle, ip: req.ip });
      res.setHeader("Retry-After", String(lockSeconds));
      return res.status(429).json({
        error: "Too many failed sign-in attempts for this account. Try again later.",
        code: "RATE_LIMITED",
        retryAfterSeconds: lockSeconds,
      });
    }

    // Always run bcrypt to prevent timing-based username enumeration
    const isValid = await comparePassword(password, user?.passwordHash ?? DUMMY_BCRYPT_HASH);
    if (!user || !isValid) {
      await recordLoginFailure(throttle, { ip: req.ip, reason: "invalid_credentials" });
      // The code, not the prose, is what the login form reads — it has to say
      // this in the reader's language (forgejo#88 finding 3).
      throw new AppError("Invalid credentials", 401, "INVALID_CREDENTIALS");
    }

    // A deactivated account is refused HERE, before any cookie is written —
    // including the two-factor challenge and the password-change token below.
    // `issueAuthCookie` enforces the same rule at the end, but only the early
    // exit satisfies what #31 actually asked for: no token of any kind is
    // handed to a disabled account, and the answer says why on the first
    // request rather than on the next one.
    if (!user.isActive) {
      throw new AppError("This account has been deactivated", 403, "ACCOUNT_DEACTIVATED");
    }

    // The password was right. Without two-factor the streak ends here; with it the
    // streak survives until the second factor is proven, or a client holding the
    // password could refresh its code-guessing budget by requesting new challenges.
    if (!user.twoFactorEnabledAt) await clearLoginFailures(throttle);

    // Two-factor: the password was right, so the session is withheld until the
    // second factor arrives. Same shape as the mustChangePassword branch below —
    // a challenge in an HttpOnly cookie, never in the response body.
    //
    // ORDER MATTERS. This block must sit ABOVE the mustChangePassword branch, not
    // below it. An account carrying both flags would otherwise be handed a
    // change_token on password alone, and POST /force-change-password consumes
    // only that cookie — so an attacker who knows the password could set a new
    // one and never meet the second factor. Two-factor first, always.
    if (user.twoFactorEnabledAt) {
      const plainChallenge = crypto.randomBytes(32).toString("hex");
      const hashedChallenge = crypto.createHash("sha256").update(plainChallenge).digest("hex");

      await prisma.user.update({
        where: { id: user.id },
        data: {
          twoFactorToken: hashedChallenge,
          twoFactorTokenExpiry: new Date(Date.now() + 5 * 60 * 1000), // 5 min
          twoFactorAttempts: 0, // a fresh challenge gets a fresh budget
        },
      });

      res.cookie("twofa_token", plainChallenge, {
        httpOnly: true,
        secure: getCookieSecure(req),
        sameSite: "strict",
        maxAge: 5 * 60 * 1000,
        path: "/",
      });
      return res.json({ requiresTwoFactor: true });
    }

    // Check if user must change password before allowing login. The same
    // question is asked again after a second factor — see issuePasswordChangeChallenge.
    if (user.mustChangePassword) {
      await issuePasswordChangeChallenge(req, res, user.id);
      return res.json({ requiresPasswordChange: true });
    }

    // Set HttpOnly cookie for security (XSS protection)
    issueAuthCookie(req, res, user);

    // Start airport seeding if the catalogue is empty OR was left truncated by
    // an interrupted run. Keying this on `count === 0` meant a partial seed
    // never got a second chance, and the missing airports resolved no timezone
    // and no country for the life of the instance.
    try {
      const { isAirportCatalogueHealthy } = await import("../services/airportSeedingService");
      const catalogueHealthy = await isAirportCatalogueHealthy();
      const seedAirportsEnv = process.env.SEED_AIRPORTS;
      const shouldSeedAirports = seedAirportsEnv !== "false";

      if (shouldSeedAirports && !catalogueHealthy) {
        // Check if seeding is already running
        const existingStatus = await prisma.airportSeedingStatus.findFirst({
          where: {
            status: { in: ["pending", "running"] },
          },
          orderBy: { createdAt: "desc" },
        });

        if (!existingStatus) {
          try {
            // Try to create a new seeding status record
            // This will fail if another process already created one (race condition protection)
            const { startAirportSeeding } = await import("../services/airportSeedingService");
            await startAirportSeeding();
            logger.info({
              operation: "login_start_airport_seeding",
              message: "Airport seeding started after first login",
              context: { userId: user.id },
            });
          } catch (error: unknown) {
            // If another process already started seeding, ignore the error
            const prismaError = error as { code?: string };
            if (prismaError.code === "P2002") {
              // P2002 = unique constraint violation (if we add a unique constraint)
              logger.debug({
                operation: "login_airport_seeding_already_running",
                message: "Airport seeding already started by another process",
                context: { userId: user.id },
              });
            } else {
              // Re-throw other errors
              throw error;
            }
          }
        }
      }
    } catch (error) {
      // Log error but don't fail login
      logger.warn({
        operation: "login_airport_seeding_error",
        message: "Failed to start airport seeding after login",
        error: {
          message: error instanceof Error ? error.message : "Unknown error",
        },
      });
    }

    res.json({
      user: {
        id: user.id,
        username: user.username,
        isAdmin: user.isAdmin,
        // The SHARED demo account, not merely a row carrying `isDemo` — see
        // utils/sharedDemo.ts. The client hides the controls the server
        // refuses; sending the raw flag hid them from the preview's own
        // admin, alex and claude too (finding C1).
        isSharedDemo: isSharedDemoAccount(user),
        // What `rejectDemoQuota` refuses: EVERY isDemo account, not only the
        // shared one. Named for the one thing it decides, so the client skips
        // a request it knows will be a 403 (acceptance 2026-09-26).
        providerQuotaRefused: user.isDemo === true,
        // The header greets by first name and falls back to the username
        // (#241). Sending it with the login response means the greeting is
        // right on the first paint instead of flashing the username.
        firstName: user.firstName,
        lastName: user.lastName,
      },
    });
  } catch (error) {
    next(error);
  }
});

// Current session. The client holds its "logged in" state in localStorage, which
// has no expiry, while the auth cookie expires after 7 days — so on boot it must
// ask the server whether the session is still real before rendering anything
// protected. Returns the same user shape as login.
router.get("/me", authenticate, async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    if (!req.userId) {
      throw new AppError("No token provided", 401);
    }

    const user = await prisma.user.findUnique({
      where: { id: req.userId },
      select: {
        id: true,
        username: true,
        isAdmin: true,
        isDemo: true,
        firstName: true,
        lastName: true,
      },
    });

    if (!user) {
      throw new AppError("Invalid token - user not found", 401);
    }

    const { isDemo, ...rest } = user;
    res.json({
      user: {
        ...rest,
        isSharedDemo: isSharedDemoAccount({ isDemo, username: user.username }),
        providerQuotaRefused: isDemo === true,
      },
      // Which scope the caller's personal access token carries; null for a cookie
      // session. Clients that refuse a token that is too powerful (travstats-mcp
      // refuses `admin`) need this, because the token string itself says nothing.
      tokenScope: req.apiToken?.scope ?? null,
    });
  } catch (error) {
    next(error);
  }
});

// Logout
router.post("/logout", async (req: Request, res: Response, next: NextFunction) => {
  try {
    // Revoke THIS cookie's token server-side: clearing the cookie alone leaves
    // a copied one valid until expiry (forgejo#412 N4).
    // The cookie is cleared first, so this browser is signed out even when the
    // revocation write fails; that failure then answers 5xx instead of "ok".
    res.clearCookie("auth_token", getAuthCookieOptions(req));
    await revokeSessionToken(req.cookies?.auth_token as string | undefined);

    res.json({ message: "Logged out successfully" });
  } catch (error) {
    next(error);
  }
});

// Change Password (requires authentication)
router.post(
  "/change-password",
  authenticate,
  requireWriteScope,
  rejectDemo,
  authLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const { oldPassword, newPassword } = changePasswordSchema.parse(req.body);
      const userId = req.userId!;

      // Find user
      const user = await prisma.user.findUnique({
        where: { id: userId },
      });

      if (!user) {
        throw new AppError("User not found", 404);
      }

      // Verify old password
      const isValid = await comparePassword(oldPassword, user.passwordHash);
      if (!isValid) {
        throw new AppError("Current password is incorrect", 401);
      }

      // Hash new password
      const newPasswordHash = await hashPassword(newPassword);

      // Update password, revoke every token (incl. paired devices) AND close
      // every session that predates it, in one step (rotateCredentials). A
      // password change that leaves old cookies or tokens working is not a
      // change anybody can rely on (audit finding AUD-003, forgejo#415). The
      // route is cookie-only, so no caller is a token cutting its own branch.
      // The old password is re-checked under the lock as the hash it matched: a
      // reset or another change that landed meanwhile wins, this one is refused.
      const updated = await rotateCredentials(
        userId,
        { passwordHash: newPasswordHash },
        {
          where: { passwordHash: user.passwordHash },
          error: () => new AppError("Current password is incorrect", 401),
        },
        // A paired-device token (the Companion, `deviceId` set) is "this phone": it stays and every
        // other token goes. A personal token without a device, like a cookie call, revokes all.
        req.apiToken?.deviceId ? req.apiToken.id : undefined
      );

      // The caller keeps theirs: they just proved the old password and are sitting
      // in front of the app. A fresh cookie is minted AFTER the cutoff, so the
      // revocation applies to everyone else. A token caller gets none: the token it
      // kept is its credential, and a token must not be exchanged for a browser session.
      if (!req.apiToken) issueAuthCookie(req, res, updated);

      logger.info({
        operation: "password_changed",
        message: "User changed password",
        context: { userId },
      });

      res.json({ message: "Password changed successfully" });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * Delete the caller's own account, at once and for good (settings rebuild).
 *
 * Re-authentication failures answer 403, not 401: the client treats every 401
 * as "your session is gone" and signs the user out, which a mistyped password
 * must not do. Re-authenticated with the password, plus the second factor where the account
 * has one — a stolen session cookie must not be enough to erase an account. The
 * typed confirmation (the username, or a legacy word) is checked first. The shared demo is refused, and so is
 * the last admin (an instance with no admin cannot be repaired from the UI).
 * Rows and files go through the same step the admin delete uses.
 */
router.delete(
  "/me",
  authenticate,
  rejectDemo,
  requireBrowserSession,
  authLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const userId = req.userId!;
      const body = deleteAccountSchema.parse(req.body);

      const user = await prisma.user.findUnique({ where: { id: userId } });
      if (!user) throw new AppError("User not found", 404);
      if (!deleteConfirmationMatches(body.confirmation, user.username)) {
        throw new AppError("Typed confirmation is wrong", 400, "DELETE_CONFIRMATION_INVALID");
      }
      if (body.passkeyResponse) {
        // The assertion proves possession AND a local gesture, so it also
        // satisfies the second factor (same reasoning as the passkey login).
        await verifyReauthAssertion(userId, body.passkeyResponse);
      } else if (!(await comparePassword(body.password!, user.passwordHash))) {
        throw new AppError("Password is incorrect", 403, "DELETE_PASSWORD_INCORRECT");
      }

      if (!body.passkeyResponse && user.twoFactorEnabledAt && user.twoFactorSecret) {
        if (!body.code && !body.recoveryCode) {
          throw new AppError(
            "A second-factor code is required",
            403,
            "DELETE_SECOND_FACTOR_REQUIRED"
          );
        }
        const accepted = body.code
          ? verifyCode(decryptSecret(user.twoFactorSecret), body.code.replace(/\s+/g, ""))
          : await consumeRecoveryCode(userId, body.recoveryCode!);
        if (!accepted) {
          throw new AppError("That code is not right", 403, "DELETE_SECOND_FACTOR_INVALID");
        }
      }

      // The last-admin refusal is decided under a lock inside removeAccount,
      // which also tells federated peers and writes the audit event.
      await removeAccount(userId, { actorId: userId, ip: req.ip });
      res.clearCookie("auth_token", getAuthCookieOptions(req));
      res.json({ deleted: true });
    } catch (error) {
      next(error);
    }
  }
);

export default router;
