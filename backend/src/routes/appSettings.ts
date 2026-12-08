import { Router, Response, NextFunction } from "express";
import { Prisma } from "../prisma";

import { prisma } from "../db";
import { authenticate, requireWriteScope, AuthRequest } from "../middleware/auth";
import { settingsLimiter } from "../middleware/rateLimit";
import { AppError } from "../middleware/errorHandler";
import { putAppSettingsSchema } from "../schemas/appSettings";

/**
 * App-settings backup/sync (`/api/v1/app-settings`).
 *
 * A per-user opaque JSON "preferences" blob the mobile app saves to and
 * restores from, so a re-paired / new device can auto-restore the user's
 * app settings (units, formats, …). The blob is scoped to the calling
 * user's `userId` — a token can only ever read or write its own owner's
 * prefs.
 *
 * Auth: Bearer PAT (the mobile app's transport) OR cookie session, via the
 * shared `authenticate` middleware. `requireWriteScope` (method-aware)
 * lets read-scoped tokens GET but blocks them from PUT; write- and
 * admin-scoped tokens may do both. Cookie sessions are unconstrained.
 */

const router = Router();

router.use(settingsLimiter);
router.use(authenticate);
// GET passes through for any valid token; PUT needs write (or admin) scope.
router.use(requireWriteScope);

interface AppExtras {
  photoScoutIgnored: string[];
  screenshotScoutIgnored: string[];
  deviceSwitches: Record<string, boolean>;
}

interface AppSettingsPayload extends AppExtras {
  prefs: Prisma.JsonValue | null;
  updatedAt: string | null;
}

const EMPTY_EXTRAS: AppExtras = {
  photoScoutIgnored: [],
  screenshotScoutIgnored: [],
  deviceSwitches: {},
};

/** The stored extras column, read defensively: a malformed value degrades to empty lists. */
const readExtras = (raw: Prisma.JsonValue | null | undefined): AppExtras => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...EMPTY_EXTRAS };
  const stored = raw as Record<string, unknown>;
  const list = (v: unknown): string[] =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  const sw =
    stored.deviceSwitches &&
    typeof stored.deviceSwitches === "object" &&
    !Array.isArray(stored.deviceSwitches)
      ? (stored.deviceSwitches as Record<string, boolean>)
      : {};
  return {
    photoScoutIgnored: list(stored.photoScoutIgnored),
    screenshotScoutIgnored: list(stored.screenshotScoutIgnored),
    deviceSwitches: sw,
  };
};

const toPayload = (
  prefs: Prisma.JsonValue | null | undefined,
  updatedAt: Date | null | undefined,
  extras: Prisma.JsonValue | null | undefined
): AppSettingsPayload => ({
  prefs: prefs ?? null,
  updatedAt: updatedAt ? updatedAt.toISOString() : null,
  ...readExtras(extras),
});

const SELECT = { appPrefs: true, appPrefsUpdatedAt: true, appExtras: true } as const;

// GET — return the calling user's stored prefs (or null if none yet).
router.get("/", async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const settings = await prisma.userSettings.findUnique({
      where: { userId: req.userId! },
      select: SELECT,
    });
    res.json(toPayload(settings?.appPrefs, settings?.appPrefsUpdatedAt, settings?.appExtras));
  } catch (error) {
    next(error);
  }
});

// PUT — upsert the calling user's prefs and/or scout fields. Only the fields the body names
// are written (an older app sending prefs alone leaves the scout fields as they were).
// Honour a client-provided `updatedAt` (last-write-wins from the device clock) else stamp now().
router.put("/", async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const parsed = putAppSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new AppError(parsed.error.issues[0]?.message ?? "Invalid app settings", 400);
    }

    const { prefs, updatedAt, photoScoutIgnored, screenshotScoutIgnored, deviceSwitches } =
      parsed.data;
    const stamp = updatedAt ? new Date(updatedAt) : new Date();

    const saved = await prisma.$transaction(async (tx) => {
      const patch: Prisma.UserSettingsUncheckedUpdateInput = {};
      if (prefs !== undefined) {
        patch.appPrefs = prefs as unknown as Prisma.InputJsonValue;
        patch.appPrefsUpdatedAt = stamp;
      }
      const touchesExtras =
        photoScoutIgnored !== undefined ||
        screenshotScoutIgnored !== undefined ||
        deviceSwitches !== undefined;
      if (touchesExtras) {
        // Two PUTs naming different fields would each read the same blob and the later write
        // would restore the other's stale values: make sure the row exists, then lock it
        // for the read-merge-write.
        await tx.userSettings.upsert({
          where: { userId: req.userId! },
          update: {},
          create: { userId: req.userId!, data: {} as unknown as Prisma.InputJsonValue },
        });
        const locked = await tx.$queryRaw<{ app_extras: Prisma.JsonValue | null }[]>`
          SELECT app_extras FROM user_settings WHERE user_id = ${req.userId!} FOR UPDATE`;
        const current = { appExtras: locked[0]?.app_extras ?? null };
        const merged: AppExtras = {
          ...readExtras(current?.appExtras),
          ...(photoScoutIgnored !== undefined && { photoScoutIgnored }),
          ...(screenshotScoutIgnored !== undefined && { screenshotScoutIgnored }),
          ...(deviceSwitches !== undefined && { deviceSwitches }),
        };
        patch.appExtras = merged as unknown as Prisma.InputJsonValue;
      }
      return tx.userSettings.upsert({
        where: { userId: req.userId! },
        update: patch,
        create: {
          ...(patch as Prisma.UserSettingsUncheckedCreateInput),
          userId: req.userId!,
          // `data` is a required non-null column on user_settings; new rows
          // created via this route get an empty settings object.
          data: {} as unknown as Prisma.InputJsonValue,
        },
        select: SELECT,
      });
    });

    res.json(toPayload(saved.appPrefs, saved.appPrefsUpdatedAt, saved.appExtras));
  } catch (error) {
    next(error);
  }
});

export default router;
