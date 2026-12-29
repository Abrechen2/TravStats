import { NextFunction, Response, Router } from "express";
import { z } from "zod";

import { prisma } from "../db";
import { authenticate, AuthRequest, requireWriteScope } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { endpointKey, exclusivePushDevices, serverPushEnabled } from "../services/push/devices";

/**
 * /api/v1/devices/me/push — the calling phone's push registration
 * (Companion spec §3.2, TravStats#156).
 *
 * Only a paired device (an API token) has a "me"; a browser session gets 400.
 * The push token and the public key go in and never come back out: GET
 * answers with the switches only. Registering while the admin has not
 * switched push on is allowed — the phone is ready the moment they do — but
 * nothing is sent until then (`serverPushEnabled` tells the phone why).
 * `mutedTripIds` is the phone's per-trip reminder switch (forgejo#286), applied
 * by the dispatcher to reminders only.
 */
export const devicePushBody = z
  .object({
    platform: z.enum(["ios", "android"]),
    token: z.string().regex(/^[A-Za-z0-9:_\-.]{16,4096}$/),
    apnsEnvironment: z.enum(["production", "sandbox"]).optional(),
    publicKey: z
      .string()
      .regex(/^[A-Za-z0-9_-]{43}$/)
      .refine((key) => Buffer.from(key, "base64url").length === 32, "publicKey must be 32 bytes"),
    flightChanges: z.boolean().default(true),
    reminders: z.boolean().default(true),
    locale: z.enum(["de", "en"]).default("de"),
    // Per-trip reminder mute (forgejo#286). Optional on purpose: a phone that
    // re-registers (token rotation) without it keeps its list.
    mutedTripIds: z.array(z.string().min(1).max(64)).max(500).optional(),
  })
  .strict();

const router = Router();
router.use(authenticate);
// PUT/DELETE change the registration; a read-only token may only GET it.
router.use(requireWriteScope);

function deviceTokenId(req: AuthRequest): string {
  if (!req.apiToken)
    throw new AppError("This route is for a paired device, not a browser session", 400);
  return req.apiToken.id;
}

router.put("/me/push", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const apiTokenId = deviceTokenId(req);
    const parsed = devicePushBody.safeParse(req.body);
    if (!parsed.success) throw new AppError("Invalid push registration", 400);
    const { mutedTripIds, ...fields } = parsed.data;
    const muted = mutedTripIds === undefined ? undefined : [...new Set(mutedTripIds)];
    const data = {
      ...fields,
      // An Android phone has no APNs environment; never store a stray one.
      apnsEnvironment:
        parsed.data.platform === "ios" ? (parsed.data.apnsEnvironment ?? "production") : null,
    };
    await prisma.$transaction(async (tx) => {
      // The OS token can survive a sign-out. Serialize claims of the same
      // endpoint, including concurrent registrations under different accounts.
      // Compare the full address below; a hash collision merely serializes work.
      const key = endpointKey(data);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('push_registration'), hashtext(${key}))`;
      await tx.devicePush.deleteMany({
        where: {
          apiTokenId: { not: apiTokenId },
          token: data.token,
          platform: data.platform,
          ...(data.platform === "ios" &&
            (data.apnsEnvironment === "sandbox"
              ? { apnsEnvironment: "sandbox" }
              : { OR: [{ apnsEnvironment: "production" }, { apnsEnvironment: null }] })),
        },
      });
      const previous = await tx.devicePush.findUnique({
        where: { apiTokenId },
        select: { token: true, platform: true, apnsEnvironment: true },
      });
      // Only a different endpoint clears a relay rejection. The calling
      // pairing keeps its own mutes, never those of a previous account.
      const changed = previous !== null && endpointKey(previous) !== key;
      await tx.devicePush.upsert({
        where: { apiTokenId },
        create: { apiTokenId, userId: req.userId!, ...data, mutedTripIds: muted ?? [] },
        update: {
          ...data,
          needsRegistration: false,
          ...(changed && { tokenRejectedAt: null }),
          ...(muted !== undefined && { mutedTripIds: muted }),
        },
      });
    });
    res.json({ registered: true, serverPushEnabled: await serverPushEnabled() });
  } catch (err) {
    next(err);
  }
});

router.get("/me/push", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const apiTokenId = deviceTokenId(req);
    const [[row], enabled] = await Promise.all([
      exclusivePushDevices({ where: { apiTokenId } }),
      serverPushEnabled(),
    ]);
    if (!row) {
      res.status(404).json({ error: "not_registered", serverPushEnabled: enabled });
      return;
    }
    const { platform, flightChanges, reminders, locale, mutedTripIds } = row;
    res.json({
      platform,
      flightChanges,
      reminders,
      locale,
      mutedTripIds,
      serverPushEnabled: enabled,
    });
  } catch (err) {
    next(err);
  }
});

router.delete("/me/push", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const apiTokenId = deviceTokenId(req);
    await prisma.devicePush.deleteMany({ where: { apiTokenId } });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

export default router;
