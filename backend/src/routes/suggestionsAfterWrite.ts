import { Router, type NextFunction, type Request, type Response } from "express";

import type { AuthRequest } from "../middleware/auth";
import { queueSuggestionReconcile } from "../services/suggestions/reconcile";

/**
 * Re-judge the pending place suggestions after every write that can cover one
 * (forgejo#439): a place visit, a lodging stay, a flight, a trip's dates. A
 * photo finding or GPS stay used to stay `pending` long after the visit that
 * answers it was logged — the reconcile ran only at the next scan.
 *
 * The `dataQualityAfterCreate` pattern: one listener in front of the domain
 * routers (several of which are frozen at their size), answering nothing. It
 * waits for the write's response and, when it succeeded, queues a detached,
 * coalesced reconcile (`queueSuggestionReconcile`). A failed reconcile never
 * touches the write.
 */
const router = Router();

/**
 * The writes that can cover a suggestion, or take a cover away — exactly the
 * routes the domain routers serve, so the OpenAPI coverage test sees no
 * phantom endpoint.
 */
export const WRITE_ROUTES = {
  post: [
    "/places",
    "/places/:id/visits",
    "/places/:id/merge",
    "/places/captures/:id/resolve",
    "/lodging",
    "/lodging/:id/stays",
    "/lodging/stays/bulk-edit",
    "/lodging-import/commit",
    "/flights",
    "/flights/bulk-edit",
    "/trips",
    "/trips/:id/stops",
    // Accepting one suggestion writes the entry that answers its twins.
    "/dawarich-stays/:id/accept",
    "/inbox/bulk",
  ],
  put: ["/flights/:id"],
  patch: [
    "/places/:id",
    "/places/visits/:visitId",
    "/lodging/:id",
    "/lodging/:id/stays/:stayId",
    "/trips/:id",
    "/trips/:id/stops/:stopId",
    "/photo-journeys/:id",
  ],
  delete: [
    "/places/:id",
    "/places/visits/:visitId",
    "/lodging/:id",
    "/lodging/:id/stays/:stayId",
    "/flights/:id",
    "/trips/:id",
    "/trips/:id/stops/:stopId",
    "/lodging-import/batches/:id",
  ],
} as const;

/** Slack for an entry stamped while the request was still arriving. */
const SINCE_SLACK_MS = 1000;
const MAX_IDS = 500;

/** The ids a request names: path parameters, and a bulk request's `ids`. */
function namedIds(params: unknown[], req: Request): string[] {
  const body: unknown = (req.body as { ids?: unknown } | undefined)?.ids;
  const listed = Array.isArray(body) ? body : [];
  return [...params, ...listed]
    .filter((id): id is string => typeof id === "string")
    .slice(0, MAX_IDS);
}

/** A place or lodging written itself, not a visit or stay under it. */
const PIN_WRITE =
  /^\/(places(\/captures\/[^/]+\/resolve|\/[^/]+(\/merge)?)?|lodging(\/[^/]+)?|lodging-import\/commit)\/?$/;

function afterWrite(req: Request, res: Response, next: NextFunction): void {
  const since = new Date(Date.now() - SINCE_SLACK_MS);
  // Read now: the params are the matched route's only while this handler runs,
  // the body is parsed by the domain router later.
  const params = Object.values(req.params);
  const pins = PIN_WRITE.test(req.path);
  res.on("finish", () => {
    const userId = (req as AuthRequest).userId;
    if (userId && res.statusCode >= 200 && res.statusCode < 300) {
      const entryIds = namedIds(params, req);
      void queueSuggestionReconcile(userId, { since, entryIds, pins });
    }
  });
  next();
}

router.post([...WRITE_ROUTES.post], afterWrite);
router.put([...WRITE_ROUTES.put], afterWrite);
router.patch([...WRITE_ROUTES.patch], afterWrite);
router.delete([...WRITE_ROUTES.delete], afterWrite);

export default router;
