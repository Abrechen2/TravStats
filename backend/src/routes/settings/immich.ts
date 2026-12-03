/**
 * Per-user Immich connection. Mounted under `/api/v1/settings/immich`, whose
 * parent router already applies `authenticate` + `requireWriteScope`.
 *
 * The API key is write-only from the client's perspective: it goes in
 * encrypted and never comes back out.
 */
import { Router, Response, NextFunction } from "express";
import { prisma } from "../../db";
import { AuthRequest } from "../../middleware/auth";
import { AppError } from "../../middleware/errorHandler";
import { encryptApiKey } from "../../utils/encryption";
import { immichConnectionSchema, immichTestSchema } from "../../schemas/immich";
import { accountMayReachPrivate } from "../../services/egress/privateTargets";
import { IMMICH_DEFAULT_MODE } from "../../services/immich/defaultMode";
import { getImmichConnection } from "../../services/immich/immichResolver";
import { testImmichConnection } from "../../services/immich/immichTester";
import { ImmichError, normalizeImmichBaseUrl } from "../../services/immich/types";
import logger from "../../utils/logger";

const router = Router();

interface ImmichUserUpdateData {
  immichBaseUrl?: string | null;
  immichApiKey?: string | null;
}

/**
 * Normalize a base URL the caller supplied, failing with the machine-readable
 * KIND rather than the prose message.
 *
 * `ImmichError` carries both, and the two are not interchangeable here: the
 * frontend's `immichFailureKind()` parses `{error}` against a fixed
 * vocabulary, so prose silently degrades to the generic toast — which is
 * exactly the outcome `invalidUrl` exists to prevent, per CLAUDE.md ("so a URL
 * typo does not send the user debugging their server version").
 */
function normalizeRequestedBaseUrl(raw: string, allowPrivate: boolean): string {
  try {
    return normalizeImmichBaseUrl(raw, { allowPrivate });
  } catch (error) {
    if (error instanceof ImmichError) throw new AppError(error.kind, 400, error.code);
    throw new AppError("invalidUrl", 400);
  }
}

async function readStatus(userId: string): Promise<Record<string, unknown>> {
  const settings = await prisma.userSettings.findUnique({
    where: { userId },
    select: { immichBaseUrl: true, immichApiKey: true },
  });
  const conn = await getImmichConnection(userId);

  return {
    baseUrl: settings?.immichBaseUrl ?? null,
    hasKey: Boolean(settings?.immichApiKey),
    // Fixed since settings v3 S6; kept in the answer for clients that still read it.
    defaultMode: IMMICH_DEFAULT_MODE,
    source: conn?.source ?? null,
    isShared: conn !== null && conn.source !== "user",
    hasAccess: conn !== null,
  };
}

router.get("/", async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    res.json(await readStatus(req.userId!));
  } catch (error) {
    next(error);
  }
});

router.put("/", async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const userId = req.userId!;
    const payload = immichConnectionSchema.parse(req.body);

    const update: ImmichUserUpdateData = {};

    if (payload.baseUrl !== undefined) {
      if (payload.baseUrl === null) {
        update.immichBaseUrl = null;
      } else {
        // Only an admin's own connection may name a LAN host (forgejo#411).
        update.immichBaseUrl = normalizeRequestedBaseUrl(
          payload.baseUrl,
          await accountMayReachPrivate(userId)
        );
      }
    }
    if (payload.apiKey !== undefined) {
      update.immichApiKey = payload.apiKey === null ? null : encryptApiKey(payload.apiKey);
    }
    // The stored key was entered for one server: another address gets it only typed again.
    if (update.immichBaseUrl && payload.apiKey === undefined) {
      const stored = await prisma.userSettings.findUnique({
        where: { userId },
        select: { immichBaseUrl: true, immichApiKey: true },
      });
      if (stored?.immichApiKey && stored.immichBaseUrl !== update.immichBaseUrl)
        // `keyRequired` is the kind the client already shows for exactly this case.
        throw new AppError("keyRequired", 400, "CREDENTIALS_REENTRY_REQUIRED");
    }
    // `payload.defaultMode` is still accepted and ignored (settings v3 S6, rule 6).

    await prisma.userSettings.upsert({
      where: { userId },
      update,
      create: { userId, data: {}, ...update },
    });

    logger.info({
      message: "immich_user_connection_updated",
      context: { userId, fields: Object.keys(update) },
    });

    res.json(await readStatus(userId));
  } catch (error) {
    next(error);
  }
});

router.post("/test", async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const body = immichTestSchema.parse(req.body);

    let baseUrl = body.baseUrl;
    let apiKey = body.apiKey;
    // A URL the caller names is held to the caller's own reach; the stored
    // admin-global connection, tested on the target it was configured for,
    // keeps the LAN access it has on every other request (forgejo#411).
    let allowPrivate = await accountMayReachPrivate(req.userId!);

    // An empty body means "test whatever is currently resolved for me".
    if (!baseUrl || !apiKey) {
      const stored = await getImmichConnection(req.userId!);
      // Machine-readable failure kind, consistent with the gallery routes.
      if (!stored) throw new AppError("notConfigured", 400);

      // A URL and the key that reaches it are ONE connection, not two fields.
      // A stored key — admin-global, ENV or the account's own — may only be spent
      // on the target it was configured for. Without that binding a session (or a
      // leaked token) could name its own server, omit the key, and have the stored
      // credential delivered to it (AUD-087; the account's own key since the
      // 2026-12-04 review). Both sides normalized, so a trailing slash is not
      // mistaken for a different target, and the normalized form is what gets tested.
      if (!apiKey && baseUrl) {
        const requested = normalizeRequestedBaseUrl(baseUrl, true);
        if (requested !== stored.baseUrl) throw new AppError("keyRequired", 400);
        baseUrl = requested;
      }

      if (!baseUrl || baseUrl === stored.baseUrl) allowPrivate = stored.allowPrivate;
      baseUrl = baseUrl ?? stored.baseUrl;
      apiKey = apiKey ?? stored.apiKey;
    }

    res.json(await testImmichConnection(baseUrl, apiKey, { allowPrivate }));
  } catch (error) {
    next(error);
  }
});

export default router;
