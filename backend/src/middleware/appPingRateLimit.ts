import rateLimit from "express-rate-limit";

import { userOrIpKey } from "./rateLimit";

/**
 * Per-user limit for the Companion's anonymous app ping (`POST /app-ping`). The app sends at
 * most one a day; ten an hour leaves room for reinstalls and retries while a loop cannot turn
 * the instance into a relay that hammers the stats receiver. Its own file because
 * `rateLimit.ts` sits at the 800-line limit.
 */
export const appPingLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 10,
  message: "Too many app pings — the app reports once a day",
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: userOrIpKey,
});
