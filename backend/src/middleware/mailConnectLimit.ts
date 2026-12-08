import type { Request } from "express";
import rateLimit, { MemoryStore, type Store } from "express-rate-limit";
import { systemLogger } from "../utils/logger";
import { userOrIpKey } from "./rateLimit";

const WINDOW_MS = 15 * 60 * 1000;
const MAX_CONNECTS = 20;

/** One store for the per-item routes AND the bulk accept, so the connect budget is shared. */
export const mailConnectStore: Store = new MemoryStore();

/** One mailbox connection per hit. */
export const mailConnectLimiter = rateLimit({
  windowMs: WINDOW_MS,
  max: MAX_CONNECTS,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many mailbox checks, please try again later" },
  keyGenerator: userOrIpKey,
  store: mailConnectStore,
});

/**
 * Spends one hit of the connect budget directly on the shared store (no response is involved):
 * false when the caller is over it. The bulk accept of mail candidates opens ONE connection, so it
 * costs one hit. A store that fails answers false too — never an unmetered connection.
 */
export async function spendMailConnect(
  req: Request,
  store: Store = mailConnectStore
): Promise<boolean> {
  try {
    const { totalHits } = await store.increment(userOrIpKey(req));
    return totalHits <= MAX_CONNECTS;
  } catch (err) {
    systemLogger.warn({
      operation: "mail_connect_budget",
      message: `connect budget unreadable, refusing: ${(err as Error)?.message ?? err}`,
    });
    return false;
  }
}
