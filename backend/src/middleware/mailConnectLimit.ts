import type { Request, Response } from "express";
import rateLimit from "express-rate-limit";
import { userOrIpKey } from "./rateLimit";

/** One mailbox connection per hit; shared by the per-item routes and the inbox's bulk accept. */
export const mailConnectLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many mailbox checks, please try again later" },
  keyGenerator: userOrIpKey,
});

/**
 * Spends one hit of the connect budget without answering the request: false when the caller is
 * over it. The bulk accept of mail candidates opens ONE connection, so it costs one hit.
 */
export function spendMailConnect(req: Request): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    // A refusal is written to the response (status 429, then a body); every other call is a no-op.
    const stub: unknown = new Proxy(function () {}, {
      get: (_t, prop) => {
        if (prop === "statusCode") return 200;
        return () => {
          if (prop === "json" || prop === "send" || prop === "end") resolve(false);
          return stub;
        };
      },
    });
    mailConnectLimiter(req, stub as Response, () => resolve(true));
  });
}
