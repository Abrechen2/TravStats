import { Router, type NextFunction, type Response } from "express";
import { z } from "zod";

import { authenticate, requireWriteScope, type AuthRequest } from "../../middleware/auth";
import { AppError } from "../../middleware/errorHandler";
import { immichProxyLimiter, statsLimiter } from "../../middleware/rateLimit";
import {
  assetSizeSchema,
  linkedAssetIdParamSchema,
  photoSourceKindSchema,
} from "../../schemas/immich";
import { sendPlaceholder, streamAsset } from "../../services/immich/assetStream";
import { createPhotoSource } from "../../services/photoSource";
import { getPhotoSourceConnection } from "../../services/photoSource/connection";
import { ImmichError } from "../../services/immich/types";
import { linkPicksSchema } from "../../schemas/place";
import {
  isSuggestedLibraryAsset,
  linkPickedPhotos,
  visitPhotoSuggestionsFor,
} from "../../services/places/visitPhotoSuggestions";
import {
  clearPhotoRefusals,
  refusePhotoSuggestions,
} from "../../services/places/visitPhotoRefusals";
import { visitChoicesFor, saveVisitChoice } from "../../services/places/visitPhotoChoices";
import logger from "../../utils/logger";

/**
 * Photographs a visit could show — "Fotos aus deiner Reise" (package 9, item 2).
 *
 * Own file on the places prefix, mounted before `places.ts` like its siblings.
 * The listing and the link share the stats bucket: each is one bounded query
 * plus, at most, one Immich day search that the asset cache then holds for a
 * minute. The thumbnail proxy shares the other proxies' bucket, because a
 * suggestion strip loads a couple of dozen tiles at once — which is why it
 * only reads the search the listing cached and never searches itself.
 *
 * ## A library id is only ever served after the server found it itself
 *
 * The thumbnail route takes an asset id from the URL, as the album proxy does,
 * and answers 404 unless that id is among the visit's suggestions — a search
 * the server ran against the caller's own connection for the visit's day and
 * the place's surroundings. Owning a visit therefore does not make this a
 * reader for the library, only for the photographs that could be linked to it.
 */
const router = Router();
router.use(authenticate);
router.use(requireWriteScope);

export const visitParamsSchema = z.object({ visitId: z.string().uuid() });

router.get(
  "/visits/:visitId/photo-suggestions",
  statsLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const params = visitParamsSchema.safeParse(req.params);
      if (!params.success) throw new AppError("Invalid visit id", 400);
      const result = await visitPhotoSuggestionsFor(req.userId!, params.data.visitId);
      if (result === null) throw new AppError("Visit not found", 404);
      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }
);

/** "Fotos auswählen": every candidate library photo of the visit, the linked ones ticked. */
router.get(
  "/visits/:visitId/photo-choices",
  statsLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const params = visitParamsSchema.safeParse(req.params);
      if (!params.success) throw new AppError("Invalid visit id", 400);
      const result = await visitChoicesFor(req.userId!, params.data.visitId);
      if (result === null) throw new AppError("Visit not found", 404);
      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }
);

const choicePickSchema = z.object({
  provider: photoSourceKindSchema,
  assetId: linkedAssetIdParamSchema,
});
export const visitChoiceSaveSchema = z
  .object({
    select: z.array(choicePickSchema).max(100).default([]),
    deselect: z.array(choicePickSchema).max(100).default([]),
  })
  .strict();

router.put(
  "/visits/:visitId/photo-choices",
  statsLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const params = visitParamsSchema.safeParse(req.params);
      if (!params.success) throw new AppError("Invalid visit id", 400);
      const body = visitChoiceSaveSchema.safeParse(req.body ?? {});
      if (!body.success) throw new AppError(body.error.message, 400);
      const result = await saveVisitChoice(req.userId!, params.data.visitId, body.data);
      if (result === null) throw new AppError("Visit not found", 404);
      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  "/visits/:visitId/photo-suggestions/link",
  statsLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const params = visitParamsSchema.safeParse(req.params);
      if (!params.success) throw new AppError("Invalid visit id", 400);
      const body = linkPicksSchema.safeParse(req.body ?? {});
      if (!body.success) throw new AppError(body.error.message, 400);
      const picks = {
        tripPhotoIds: [...new Set(body.data.tripPhotoIds)],
        assetIds: [...new Set(body.data.assetIds)],
        provider: body.data.provider,
      };
      const result = await linkPickedPhotos(req.userId!, params.data.visitId, picks);
      if (result === null) throw new AppError("Visit not found", 404);
      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * POST /visits/:visitId/photo-suggestions/refusals — "Nicht diese", kept per
 * visit so the suggestion does not come back (forgejo#132 item 13). Same body
 * as a link; a trip photo that is not the caller's is skipped and counted.
 */
router.post(
  "/visits/:visitId/photo-suggestions/refusals",
  statsLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const params = visitParamsSchema.safeParse(req.params);
      if (!params.success) throw new AppError("Invalid visit id", 400);
      const body = linkPicksSchema.safeParse(req.body ?? {});
      if (!body.success) throw new AppError(body.error.message, 400);
      const result = await refusePhotoSuggestions(req.userId!, params.data.visitId, {
        tripPhotoIds: [...new Set(body.data.tripPhotoIds)],
        assetIds: [...new Set(body.data.assetIds)],
        provider: body.data.provider,
      });
      if (result === null) throw new AppError("Visit not found", 404);
      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }
);

/** DELETE /visits/:visitId/photo-suggestions/refusals — offer the refused ones again. */
router.delete(
  "/visits/:visitId/photo-suggestions/refusals",
  statsLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const params = visitParamsSchema.safeParse(req.params);
      if (!params.success) throw new AppError("Invalid visit id", 400);
      const result = await clearPhotoRefusals(req.userId!, params.data.visitId);
      if (result === null) throw new AppError("Visit not found", 404);
      res.json({ success: true, data: result });
    } catch (err) {
      next(err);
    }
  }
);

router.get(
  "/visits/:visitId/photo-suggestions/library/:assetId/file",
  immichProxyLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const params = visitParamsSchema.safeParse(req.params);
      if (!params.success) throw new AppError("Invalid visit id", 400);
      const assetId = linkedAssetIdParamSchema.safeParse(req.params.assetId);
      if (!assetId.success) throw new AppError("Invalid asset id", 400);
      const provider = photoSourceKindSchema.safeParse(req.query.provider ?? "immich");
      if (!provider.success) throw new AppError("Invalid provider", 400);
      const size = assetSizeSchema.safeParse(req.query.size ?? "thumbnail");
      if (!size.success) throw new AppError("Invalid size", 400);

      const suggested = await isSuggestedLibraryAsset(
        req.userId!,
        params.data.visitId,
        assetId.data,
        provider.data
      );
      // One answer for "not your visit" and "not a suggestion": both are 404,
      // in the failure-kind vocabulary the Immich proxies share.
      if (!suggested) throw new AppError("notFound", 404);

      const etag = `"${provider.data === "immich" ? "" : `${provider.data}-`}${assetId.data}-${size.data}"`;
      if (req.headers["if-none-match"] === etag) {
        res.status(304).end();
        return;
      }
      const conn = await getPhotoSourceConnection(provider.data, req.userId!);
      if (!conn) {
        res.status(409).json({ error: "notConfigured" });
        return;
      }
      await streamAsset(
        res,
        createPhotoSource(provider.data, conn),
        assetId.data,
        size.data,
        etag,
        req.headers.range
      );
    } catch (error) {
      if (error instanceof ImmichError) {
        logger.warn({ message: "immich_proxy_upstream_failure", context: { kind: error.kind } });
        sendPlaceholder(res, error.kind === "notFound" ? 404 : 502);
        return;
      }
      next(error);
    }
  }
);

export default router;
