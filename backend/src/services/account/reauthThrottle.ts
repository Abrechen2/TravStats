import { AppError } from "../../middleware/errorHandler";
import {
  clearLoginFailures,
  loginLockRemainingSeconds,
  recordLoginFailure,
} from "../auth/loginThrottle";

/**
 * Failed re-authentications are counted per account, with the same bounded
 * backoff as the sign-in (`loginThrottle`), under a key of their own. A stolen
 * session cookie otherwise lets a thief guess the password (or a passkey or
 * second-factor code) at the speed of the route: a per-route request limiter
 * does not count failures. The counting sits here, in the check itself, so
 * every route that re-authenticates (account export, passkey registration,
 * recovery-key reveal, backup restore, account deletion) is covered at once.
 */
const reauthKey = (userId: string): string => `r:${userId}`;

/**
 * Runs one re-authentication check. Refuses with 429 `REAUTH_THROTTLED` (and
 * `retryAfterSeconds`) while the account is locked, WITHOUT running the check;
 * counts a 403 refusal; a pass ends the streak. Other errors (no passkey
 * support, user not found) are not guesses and are not counted.
 */
export async function withReauthThrottle(
  userId: string,
  check: () => Promise<void>
): Promise<void> {
  const key = reauthKey(userId);
  const lockSeconds = await loginLockRemainingSeconds(key);
  if (lockSeconds > 0) {
    throw new AppError(
      "Too many failed confirmations. Try again later.",
      429,
      "REAUTH_THROTTLED",
      undefined,
      { retryAfterSeconds: lockSeconds }
    );
  }
  try {
    await check();
  } catch (error) {
    if (error instanceof AppError && error.statusCode === 403) {
      await recordLoginFailure(key, { reason: error.code ?? "reauth_refused" });
    }
    throw error;
  }
  await clearLoginFailures(key);
}
