/**
 * Admin-global Immich connection (tier 2 of the resolver). Mounted under
 * `/api/v1/admin/immich`; the parent applies `authenticate` + `requireAdmin`
 * + `requireWriteScope`.
 *
 * Mirrors `admin/apiKeys.ts`: the stored key is returned masked, and a masked
 * value coming back in a PUT is treated as "unchanged" rather than stored.
 */
import { Router, Response, NextFunction } from "express";
import { prisma } from "../../db";
import { AuthRequest } from "../../middleware/auth";
import { AppError } from "../../middleware/errorHandler";
import { decryptApiKey, encryptApiKey } from "../../utils/encryption";
import { immichConnectionSchema, immichTestSchema } from "../../schemas/immich";
import { testImmichConnection } from "../../services/immich/immichTester";
import { ImmichError, normalizeImmichBaseUrl } from "../../services/immich/types";
import logger from "../../utils/logger";
import { ensureAdminSettingsRow } from "../../services/adminSettingsRow";

const router = Router();

interface ImmichAdminUpdateData {
  globalImmichBaseUrl?: string | null;
  globalImmichApiKey?: string | null;
}

function maskKey(encrypted: string | null | undefined): string | null {
  if (!encrypted) return null;
  const plain = decryptApiKey(encrypted);
  if (!plain) return null;
  if (plain.length <= 8) return "****";
  return `${plain.slice(0, 4)}****${plain.slice(-4)}`;
}

/**
 * A value the client echoed back from a masked GET carries no new secret. Also
 * true for an empty string (`!value`) — the write branch below is skipped
 * entirely for one, so it is a no-op, not a wipe. Only an explicit `null`
 * clears the stored field.
 */
/** Both sides normalized, so a trailing slash is not mistaken for another server. */
function sameTarget(requested: string, stored: string | null | undefined): boolean {
  if (!stored) return false;
  try {
    return normalizeImmichBaseUrl(requested, { allowPrivate: true }) === stored;
  } catch {
    return false;
  }
}

function looksMasked(value: string | null | undefined): boolean {
  return !value || value.includes("****");
}

router.get("/", async (_req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const admin = await prisma.adminSettings.findFirst({ orderBy: { id: "asc" } });
    res.json({
      baseUrl: admin?.globalImmichBaseUrl ?? null,
      apiKey: maskKey(admin?.globalImmichApiKey),
    });
  } catch (error) {
    next(error);
  }
});

router.put("/", async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const payload = immichConnectionSchema.parse(req.body);
    const data: ImmichAdminUpdateData = {};

    if (payload.baseUrl !== undefined) {
      if (payload.baseUrl === null) {
        data.globalImmichBaseUrl = null;
      } else {
        try {
          data.globalImmichBaseUrl = normalizeImmichBaseUrl(payload.baseUrl, {
            allowPrivate: true,
          });
        } catch (error) {
          // The machine-readable KIND, not the prose message: the admin card
          // renders through the same `immichFailureKind()` vocabulary as the
          // user card, and prose degrades to the generic toast.
          throw new AppError(error instanceof ImmichError ? error.kind : "invalidUrl", 400);
        }
      }
    }
    if (payload.apiKey !== undefined && !looksMasked(payload.apiKey)) {
      data.globalImmichApiKey = payload.apiKey === null ? null : encryptApiKey(payload.apiKey);
    } else if (payload.apiKey === null) {
      data.globalImmichApiKey = null;
    }

    // The stored key was entered for one server: a new address gets it only typed again.
    if (data.globalImmichBaseUrl && data.globalImmichApiKey === undefined) {
      const current = await prisma.adminSettings.findFirst({ orderBy: { id: "asc" } });
      if (current?.globalImmichApiKey && current.globalImmichBaseUrl !== data.globalImmichBaseUrl) {
        // `keyRequired` is the kind the admin card already words for exactly this case.
        throw new AppError("keyRequired", 400, "CREDENTIALS_REENTRY_REQUIRED");
      }
    }
    await prisma.adminSettings.update({ where: { id: await ensureAdminSettingsRow() }, data });

    logger.info({
      message: "immich_global_connection_updated",
      context: { fields: Object.keys(data) },
    });

    const admin = await prisma.adminSettings.findFirst({ orderBy: { id: "asc" } });
    res.json({
      baseUrl: admin?.globalImmichBaseUrl ?? null,
      apiKey: maskKey(admin?.globalImmichApiKey),
    });
  } catch (error) {
    next(error);
  }
});

router.post("/test", async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const body = immichTestSchema.parse(req.body);
    const admin = await prisma.adminSettings.findFirst({ orderBy: { id: "asc" } });

    const ownKey = body.apiKey && !looksMasked(body.apiKey) ? body.apiKey : null;
    const baseUrl = body.baseUrl ?? admin?.globalImmichBaseUrl ?? null;
    const apiKey = ownKey ?? decryptApiKey(admin?.globalImmichApiKey);
    // The stored key is spent only on the server it was entered for.
    if (
      !ownKey &&
      body.baseUrl &&
      admin?.globalImmichApiKey &&
      !sameTarget(body.baseUrl, admin.globalImmichBaseUrl)
    ) {
      throw new AppError("keyRequired", 400, "CREDENTIALS_REENTRY_REQUIRED");
    }

    // Machine-readable failure kind, consistent with the gallery routes.
    if (!baseUrl || !apiKey) throw new AppError("notConfigured", 400);

    res.json(await testImmichConnection(baseUrl, apiKey, { allowPrivate: true }));
  } catch (error) {
    next(error);
  }
});

export default router;
