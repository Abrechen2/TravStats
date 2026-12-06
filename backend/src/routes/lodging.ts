import { Router, Response, NextFunction } from "express";
import {
  propagateDeletes,
  propagateWrites,
  shareSnapshots,
  SHARE_TX_TIMEOUT_MS,
} from "../services/sharing/propagate";
import { resolveCountryCode } from "../shared/geo/countryCode";
import { Prisma } from "../prisma";
import { z } from "zod";
import { prisma } from "../db";
import { authenticate, requireWriteScope, AuthRequest } from "../middleware/auth";
import { fxPreviewLimiter } from "../middleware/rateLimit";
import { AppError } from "../middleware/errorHandler";
import * as fx from "../services/fx/resolver";
import { resolveLocation } from "./lodgingGeocode";
import proposeRouter from "./lodging/propose";
import entrySuggestionsRouter from "./lodging/entrySuggestions";
import stayListRouter from "./lodging/stayList";
import deleteFactsRouter from "./lodging/deleteFacts";
import ratingCategoriesRouter from "./lodging/ratingCategories";
import { computeAggregates, type LodgingListItem } from "../services/lodging/listView";
import {
  queryLodgingPage,
  LODGING_LIST_DEFAULT_LIMIT,
  LODGING_LIST_MAX_LIMIT,
} from "../services/lodging/listQuery";
import { queryLodgingFacets } from "../services/lodging/listFacets";
import { requireUser } from "../middleware/auth";
import {
  applyFxSnapshot,
  applyManualRate,
  resolveFxFields,
  type FxSnapshotOutcome,
} from "../services/fx/stayFx";

// Re-exported: `services/lodging/lodgingImportCommit.ts`, `lodgingChains.ts`
// and two test files name THIS module for them, and the split that moved them
// out is not a reason to rewrite their imports.
export { applyFxSnapshot, applyManualRate, resolveFxFields, type FxSnapshotOutcome };
export {
  computeAggregates,
  deriveOverallRating,
  type LodgingAggregates,
  type LodgingListItem,
} from "../services/lodging/listView";
import staysRouter from "./lodging/stays";
import { withLodgingStayTimes } from "../services/lodging/timesDto";
import { todayFor, withStayDays } from "../services/entryDay/entryDay";
import { createLodgingRecord } from "../services/lodging/createLodging";
import { createOnce, takeClientRef } from "../services/sync/clientRef";
import { osmRefToStore } from "../services/lodging/osmRef";
import {
  createLodgingSchema,
  updateLodgingSchema,
  lodgingQuerySchema,
  currencyField,
} from "../schemas/lodging";
import logger from "../utils/logger";
import {
  collectLodgingPhotoFilenames,
  removeLodgingPhotoFiles,
} from "../services/lodging/deleteLodgingPhotoFiles";
import { getBaseCurrency } from "../services/fx/snapshot";
import { assertChainsVisible } from "../services/lodging/chainScope";
import { lodgingStaysCoveredBy } from "../services/loyalty/listFilters";
import type { LodgingListQuery, LodgingQueryInput } from "../schemas/lodging";

// Re-exported: every existing import site names this module.
export { getBaseCurrency };

const router = Router();
router.use(authenticate);
// Method-aware: GET passes through, so read-only PATs keep read access but
// cannot POST/PATCH/DELETE — consistent with routes/cruises.ts.
router.use(requireWriteScope);

// Exported so routes/lodgingChains.ts's chain-detail endpoint can reuse the
// SAME include shape + aggregate derivation as the lodging list, instead of
// re-deriving stayCount/nights/overallRating/totalSpendBase a second time.
export const LODGING_INCLUDE = { stays: true, chain: true } satisfies Prisma.LodgingInclude;
export type LodgingListRow = Prisma.LodgingGetPayload<{ include: typeof LODGING_INCLUDE }>;

// Query shape for GET /fx-preview — a live, read-only rate lookup for the
// stay editor's FX readout. Kept local to this file (like lodgingChains.ts's
// chainQuerySchema) since nothing else needs it.
const fxPreviewQuerySchema = z.object({
  amount: z.coerce.number().min(0),
  from: currencyField,
  // Calendar day only (YYYY-MM-DD) — the same granularity applyFxSnapshot
  // snapshots on save. No time-of-day component to avoid the local-timezone
  // reinterpretation trap that motivated isoDateTimeRequired in schemas/lodging.ts.
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD"),
});

/** The request, with a loyalty card's coverage resolved to hotel ids. */
async function listQuery(q: LodgingQueryInput, userId: string): Promise<LodgingListQuery> {
  if (q.membershipId === undefined) return q;
  const covered = await lodgingStaysCoveredBy(userId, q.membershipId, q.year);
  return { ...q, coveredLodgingIds: covered.lodgingIds, countedStayIds: covered.stayIds };
}

// ---- Lodging CRUD ----

router.get("/", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    const parsed = lodgingQuerySchema.safeParse(req.query);
    if (!parsed.success) throw new AppError(parsed.error.message, 400);

    // Fetched ONCE for the whole list — every lodging's totalSpendBase is
    // filtered against the SAME current base currency (finding 2), and the
    // spend sort below orders by that same currency.
    const baseCurrency = await getBaseCurrency(userId);

    // The page is decided in SQL (services/lodging/listQuery.ts). It used to
    // be decided here: the full filtered set was loaded with its stays, the
    // aggregates derived in JavaScript, the array sorted and only THEN sliced
    // — correct, and unbounded, which the 2026-09-19 audit measured as reading
    // every lodging and every stay of the account to draw one page.
    //
    // Only the ORDER and the TOTAL come from that query. The rows themselves
    // are read here and their figures still derived by `computeAggregates`
    // from the shared rules, so the SQL never becomes a second source for a
    // number the user reads; `listSql.parity.test.ts` holds the two together.
    const query = await listQuery(parsed.data, userId);
    const { ids, total } = await queryLodgingPage({ userId, query, baseCurrency });
    // A loyalty link counts only the card's stays (`countedStayIds`); the row
    // keeps every stay it has, but its figures read the counted ones.
    const counted = query.countedStayIds ? new Set(query.countedStayIds) : null;
    const lodgings = await prisma.lodging.findMany({
      // `userId` as well as the ids, although the query that produced them was
      // already scoped to this account. Ownership belongs in the query that
      // reads the row, not two functions away: an id list is a foreign key and
      // a foreign key proves existence, not ownership. This read has no way of
      // knowing where its ids came from, so it asks.
      where: { id: { in: ids }, userId },
      include: LODGING_INCLUDE,
    });
    // `in` has no order of its own, so the page is put back into the order the
    // query decided. Reading the database's arbitrary order instead would sort
    // each page by itself — the truncated-slice bug one level down.
    const byId = new Map(lodgings.map((l) => [l.id, l]));
    const today = await todayFor(userId, req.header("x-client-zone") ?? null);
    const rows: LodgingListItem[] = ids.flatMap((id) => {
      const lodging = byId.get(id);
      return lodging === undefined
        ? []
        : [
            {
              ...withStayDays(withLodgingStayTimes(lodging), today),
              ...computeAggregates(
                counted ? lodging.stays.filter((s) => counted.has(s.id)) : lodging.stays,
                baseCurrency
              ),
            },
          ];
    });

    // `meta.total` is the count of the FULL filtered set, before the page
    // slice — without it a client asking for a page has no way to tell a
    // truncated result apart from "that's really all of them", and no way to
    // know how many pages are left.
    res.json({
      success: true,
      data: rows,
      meta: {
        total,
        limit: Math.min(parsed.data.limit ?? LODGING_LIST_DEFAULT_LIMIT, LODGING_LIST_MAX_LIMIT),
        offset: parsed.data.offset ?? 0,
      },
    });
  } catch (err) {
    next(err);
  }
});

// The filter bar's options and the figures above the table. Separate from the
// list on purpose: a page changes on every click, these change only when the
// filters do, so tying them together would recount the library per keystroke.
// Registered BEFORE `/:id`, or Express reads "facets" as a lodging id.
router.get("/facets", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    const parsed = lodgingQuerySchema.safeParse(req.query);
    if (!parsed.success) throw new AppError(parsed.error.message, 400);
    const query = await listQuery(parsed.data, userId);
    res.json({ success: true, data: await queryLodgingFacets({ userId, query }) });
  } catch (err) {
    next(err);
  }
});

// Read-only preview for the stay editor's live FX readout — NEVER the
// authoritative snapshot (that stays exactly `applyFxSnapshot`, computed at
// stay create/update time and persisted on the stay row). This is a
// same-origin proxy onto the same `fx.convertToBase` helper so the frontend
// can show a rate preview without the app's CSP (`connect-src 'self'` in
// index.ts) blocking a direct browser call to the external Frankfurter API.
// Must be registered BEFORE `/:id` below — otherwise Express would match
// "fx-preview" as an `:id` path param instead of this literal route.
router.get(
  "/fx-preview",
  fxPreviewLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const userId = requireUser(req);
      const parsed = fxPreviewQuerySchema.safeParse(req.query);
      if (!parsed.success) throw new AppError(parsed.error.message, 400);

      const baseCurrency = await getBaseCurrency(userId);
      const conv = await fx.convertToBase(
        parsed.data.amount,
        parsed.data.from,
        baseCurrency,
        new Date(`${parsed.data.date}T00:00:00.000Z`)
      );
      res.json({
        success: true,
        // null when the ECB lookup fails — the frontend must render nothing
        // rather than guess, same contract as the persisted FX snapshot fields.
        data: conv ? { ...conv, baseCurrency } : null,
      });
    } catch (err) {
      next(err);
    }
  }
);

// "Is this that house?" lives in `lodging/propose` — mounted HERE so the
// literal path is matched before `/:id` could read "propose" as an id.
router.use(proposeRouter);
// Before `/:id`, which would read "rating-categories" as a lodging id.
router.use(ratingCategoriesRouter);
// Same reason: "entry-suggestions" is a literal path, not a lodging id.
router.use(entrySuggestionsRouter);
// And "stays": the chronological view across houses.
router.use(stayListRouter);

router.get("/:id", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    const lodging = await prisma.lodging.findFirst({
      where: { id: req.params.id, userId },
      include: { chain: true, stays: { orderBy: { checkIn: "desc" } } },
    });
    if (!lodging) throw new AppError("Lodging not found", 404);
    const baseCurrency = await getBaseCurrency(userId);
    res.json({
      success: true,
      data: {
        ...withStayDays(
          withLodgingStayTimes(lodging),
          await todayFor(userId, req.header("x-client-zone") ?? null)
        ),
        ...computeAggregates(lodging.stays, baseCurrency),
      },
    });
  } catch (err) {
    next(err);
  }
});

router.post("/", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    // An outbox replay carries the key it minted (forgejo#283): a repeat
    // answers the lodging the first POST made, 200 instead of 201.
    const { clientRef, rest: body } = takeClientRef(req.body);
    const { created, result: lodging } = await createOnce({
      userId,
      clientRef,
      kind: "lodging",
      payload: body,
      create: async (claim) => {
        const parsed = createLodgingSchema.safeParse(body);
        if (!parsed.success) throw new AppError(parsed.error.message, 400);

        // Both directions — see resolveLocation in lodgingGeocode.ts. A typed
        // address gets coordinates, a dropped pin gets its address filled in.
        // Never blocks the save: every failure path resolves to "no change".
        const location = await resolveLocation(parsed.data);

        // dataSource is provenance metadata, never client-set (finding 1) —
        // a lodging created through this endpoint was hand-entered by the user.
        // The ISO code is derived from the EFFECTIVE country inside the shared
        // writer (`services/lodging/createLodging.ts`), which the spreadsheet
        // import uses too.
        return createLodgingRecord(userId, parsed.data, {
          dataSource: "manual",
          location,
          include: LODGING_INCLUDE,
          claim,
        });
      },
      replay: (id) => prisma.lodging.findFirst({ where: { id, userId }, include: LODGING_INCLUDE }),
    });
    if (created) logger.info({ operation: "lodging_create", lodgingId: lodging.id, userId });
    const baseCurrency = await getBaseCurrency(userId);
    res.status(created ? 201 : 200).json({
      success: true,
      data: { ...withLodgingStayTimes(lodging), ...computeAggregates(lodging.stays, baseCurrency) },
    });
  } catch (err) {
    next(err);
  }
});

router.patch("/:id", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    const existing = await prisma.lodging.findFirst({ where: { id: req.params.id, userId } });
    if (!existing) throw new AppError("Lodging not found", 404);

    const parsed = updateLodgingSchema.safeParse(req.body);
    if (!parsed.success) throw new AppError(parsed.error.message, 400);
    const { osmRef, ...input } = parsed.data;
    if (input.chainId != null) await assertChainsVisible(userId, [input.chainId]);
    const externalRef = await osmRefToStore(userId, osmRef, existing);

    // See resolveLocation in lodgingGeocode.ts: geocodes when the address
    // changed OR the row still has no pin, and reverse-fills any address
    // field left empty. An absent key means "leave that column untouched",
    // never "clear it", so a failed lookup can't wipe good data.
    const location = await resolveLocation(input, existing);

    // An absent `country` key means "leave it alone" — deriving from the stored
    // value would rewrite a column the request never mentioned.
    const patched = { ...input, ...location };
    // The house is a fact of every stay in it: its shared stays carry the
    // change to the other members' copies (design 2026-10-09, decision 2).
    // One transaction: a propagation that fails must not leave the house
    // changed while the other members' copies still carry the old facts.
    const lodging = await prisma.$transaction(
      async (tx) => {
        const stayIds = (
          await tx.lodgingStay.findMany({
            where: { lodgingId: existing.id, userId, shareKey: { not: null } },
            select: { id: true },
          })
        ).map((s) => s.id);
        const before = await shareSnapshots(tx, "lodgingStay", stayIds);
        const updated = await tx.lodging.update({
          where: { id: existing.id },
          data: {
            ...patched,
            ...(patched.country !== undefined
              ? { isoCountryCode: resolveCountryCode(patched.country) }
              : {}),
            ...(externalRef !== undefined && { externalRef }),
          },
          include: LODGING_INCLUDE,
        });
        await propagateWrites(tx, userId, "lodgingStay", stayIds, before);
        return updated;
      },
      { timeout: SHARE_TX_TIMEOUT_MS }
    );
    const baseCurrency = await getBaseCurrency(userId);
    res.json({
      success: true,
      data: { ...withLodgingStayTimes(lodging), ...computeAggregates(lodging.stays, baseCurrency) },
    });
  } catch (err) {
    next(err);
  }
});

router.delete("/:id", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    const existing = await prisma.lodging.findFirst({ where: { id: req.params.id, userId } });
    if (!existing) throw new AppError("Lodging not found", 404);
    // LodgingStay.lodgingId is onDelete: Cascade (schema.prisma) — the DB
    // removes dependent stays itself, no manual cleanup needed here.
    // The photo FILES are a different matter: the cascade takes their rows and
    // with them the only record of their names, so they are read first and the
    // bytes removed after the row is gone (AUD-042).
    const photoFiles = await collectLodgingPhotoFilenames({ id: existing.id });
    await prisma.$transaction(async (tx) => {
      // The cascade deletes the stays: their shared copies' members are told.
      const stays = await tx.lodgingStay.findMany({
        where: { lodgingId: existing.id, userId, shareKey: { not: null } },
        select: { id: true },
      });
      const gone = await shareSnapshots(
        tx,
        "lodgingStay",
        stays.map((s) => s.id)
      );
      await tx.lodging.delete({ where: { id: existing.id } });
      await propagateDeletes(tx, userId, [...gone.values()]);
    });
    removeLodgingPhotoFiles(photoFiles);
    res.status(204).send();
  } catch (err) {
    next(err);
  }
});

// Stay CRUD lives in `lodging/stays` — the same paths, mounted here so the
// order Express matches in is unchanged.
router.use(staysRouter);
router.use(deleteFactsRouter);

export default router;
