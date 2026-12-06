import { Router, Response, NextFunction } from "express";
import { CRUISE_AIS_TRACK_REF } from "../services/vessel/cruiseAisTrack";
import { syncCompanionLinks } from "../services/companions/travellerFacts";
import {
  pairStops,
  readStopLinks,
  restoreStopLinks,
} from "../services/photoLinking/cruiseStopCarry";
import { z } from "zod";
import { prisma } from "../db";
import { authenticate, requireWriteScope, AuthRequest } from "../middleware/auth";
import { statsLimiter } from "../middleware/rateLimit";
import { AppError } from "../middleware/errorHandler";
import { fileReceipts, takeDocumentIds } from "../services/documents/documentService";
import { createOnce, takeClientRef, type ClaimClientRef } from "../services/sync/clientRef";
import { assertReferencesOwned } from "../utils/ownedReferences";
import { createCruiseSchema, updateCruiseSchema } from "../schemas/cruise";
import { CRUISE_INCLUDE } from "./cruises/include";
import { createCruiseRecord } from "../services/cruise/createCruise";
import { cruiseListHandler } from "./cruises/list";
import { cruiseFacetsHandler } from "./cruises/facets";
import { checkAndUpdateAchievements, recheckAchievements } from "../utils/achievements";
import { restatusTrips } from "../services/trip/restatusTrips";
import {
  buildCruiseGeometry,
  CRUISE_GEOMETRY_INCLUDE,
  type GeometryFeatureCollection,
} from "../services/cruise/cruiseGeometry";
import {
  precomputeLegDistances,
  recomputeLegsForCruise,
} from "../services/cruiseDistance/cruiseLegService";
import { cruiseExternalRef } from "../services/importProvenance";
import { deriveCruiseStatus, CRUISE_PASSTHROUGH } from "../shared/statusDerivation";
import { recomputeTripStatus } from "../services/tripStatusService";
import { resolveCompanions } from "../services/companionService";
import { getBaseCurrency } from "../services/fx/snapshot";
import { refreshFxOnEdit } from "../services/fx/refreshOnEdit";
import logger from "../utils/logger";
import { cruiseDayColumns, stopColumnsFromRequest } from "../services/timeModel/cruiseColumns";
import { keepStoredDay } from "../services/timeModel/dayColumns";
import { dayAnchorNowFor } from "../shared/time/profileZone";
import { withCruiseCo2 } from "../services/co2/rideDto";
import { withCruiseTimes } from "../services/cruise/timesDto";
import { propagateDelete, propagateWrite, shareSnapshot } from "../services/sharing/propagate";
import { carryOverAllAboard } from "../services/cruise/stopCarryOver";
import { CRUISE_STOP_ORDER_BY } from "../shared/cruise/stopOrder";
import { cruiseDayFields, todayFor } from "../services/entryDay/entryDay";

const router = Router();
router.use(authenticate);
// Method-aware: GET passes through, so read-only PATs keep read access but
// cannot POST/PATCH/DELETE cruises — consistent with flights/trips.
router.use(requireWriteScope);

const requireUser = (req: AuthRequest): string => {
  if (!req.userId) throw new AppError("Not authenticated", 401);
  return req.userId;
};

// One page of the logbook. The handler lives in ./cruises/list.ts, with the
// filters and the ordering it cannot push into a Prisma `orderBy`.
router.get("/", cruiseListHandler);

// The option lists and figures drawn AROUND that page. Before "/:id", which
// would otherwise read "facets" as a cruise id.
router.get("/facets", cruiseFacetsHandler);

router.get("/:id", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    const cruise = await prisma.cruise.findFirst({
      where: { id: req.params.id, userId },
      include: CRUISE_INCLUDE,
    });
    if (!cruise) throw new AppError("Cruise not found", 404);
    const today = await todayFor(userId, req.header("x-client-zone") ?? null);
    res.json({
      success: true,
      data: { ...withCruiseCo2(withCruiseTimes(cruise)), ...cruiseDayFields(cruise, today) },
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/v1/cruises/:id/geometry
 *
 * Returns a GeoJSON FeatureCollection with one LineString per
 * consecutive port pair in the cruise itinerary. Each LineString is
 * the 3-8 waypoint output of the schematic coarse router, which the
 * frontend splines into a smooth continental-detour curve.
 *
 * Stops without a resolved port (sea-days, unplaced stops) are
 * skipped. `routed: false` (ports on disconnected seas) legs still
 * produce a 2-vertex direct-chord feature — the frontend renders it
 * identically to a routed one so the map is never visually broken.
 */
/**
 * POST /api/v1/cruises/geometry/batch
 *
 * Body: { ids: string[] } (max 100 cruise UUIDs)
 * Returns: { success: true, data: { [cruiseId]: FeatureCollection } }
 *
 * Eliminates the dashboard's previous N sequential GETs for N cruises.
 * Cruises not owned by the requesting user are silently skipped (the
 * key is omitted from the response). Inside, each cruise's leg loop
 * benefits from `computeSchematicRoute`'s in-memory cache so the second
 * cruise that crosses the same port-pair is a Map.get.
 *
 * Defined BEFORE the `/:id/geometry` route so Express doesn't try to
 * match `geometry` as the `:id` parameter.
 *
 * The two geometry routes are the only rate-limited ones in this router, and
 * they reuse `statsLimiter` — they are the same thing it already guards: an
 * expensive READ on the dashboard's render path. One call here fans out to
 * 100 cruises × their legs, and every cold leg is an A* through the marnet
 * graph (`computeSchematicRoute`). The LRU cache makes a repeat leg a Map.get,
 * so the ceiling is only reached by a caller who keeps asking for pairs nobody
 * has asked for yet. 30/min is one batch per dashboard render with two orders
 * of magnitude to spare.
 *
 * The WRITE routes below deliberately stay unlimited even though they also
 * route (`recomputeLegsForCruise` → `computeLegDistance`): their fan-out is
 * one cruise's stops, not a hundred cruises', and the marnet graph is built
 * once per process. If cruise writes ever gain a bulk endpoint, that changes
 * and this decision has to be revisited.
 */
const geometryBatchSchema = z.object({
  ids: z.array(z.string().uuid()).min(1).max(100),
});

router.post(
  "/geometry/batch",
  statsLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const userId = requireUser(req);
      const parsed = geometryBatchSchema.safeParse(req.body);
      if (!parsed.success) throw new AppError(parsed.error.message, 400);

      const cruises = await prisma.cruise.findMany({
        where: { id: { in: parsed.data.ids }, userId },
        include: CRUISE_GEOMETRY_INCLUDE,
      });

      const computedAt = Date.now();
      const data: Record<string, GeometryFeatureCollection> = {};
      let totalRouted = 0;
      let totalDirect = 0;

      // Parallel — each leg lookup is sub-millisecond after the first
      // miss, so concurrency just amortises the cache misses across
      // cruises without overloading anything.
      const results = await Promise.all(
        cruises.map(async (cruise) => ({ id: cruise.id, ...(await buildCruiseGeometry(cruise)) }))
      );
      for (const r of results) {
        data[r.id] = r.collection;
        totalRouted += r.routedLegs;
        totalDirect += r.directLegs;
      }

      logger.info({
        operation: "cruise_geometry_batch",
        userId,
        requested: parsed.data.ids.length,
        returned: cruises.length,
        routedLegs: totalRouted,
        directLegs: totalDirect,
        durationMs: Date.now() - computedAt,
      });

      res.json({ success: true, data });
    } catch (err) {
      next(err);
    }
  }
);

// Same routing cost as the batch route above, one cruise at a time — same bucket.
router.get(
  "/:id/geometry",
  statsLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const userId = requireUser(req);
      const cruise = await prisma.cruise.findFirst({
        where: { id: req.params.id, userId },
        include: CRUISE_GEOMETRY_INCLUDE,
      });
      if (!cruise) throw new AppError("Cruise not found", 404);

      const computedAt = Date.now();
      const { collection, routedLegs, directLegs } = await buildCruiseGeometry(cruise);

      logger.info({
        operation: "cruise_geometry_computed",
        cruiseId: cruise.id,
        userId,
        stops: cruise.stops.filter((s) => !s.isAtSea && s.port !== null).length,
        routedLegs,
        directLegs,
        durationMs: Date.now() - computedAt,
      });

      res.json({ success: true, data: collection });
    } catch (err) {
      next(err);
    }
  }
);

export async function createCruiseHandler(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const userId = requireUser(req);
    // An outbox replay carries the key it minted (forgejo#283): a repeat
    // answers the cruise the first POST made, 200 instead of 201.
    const { clientRef, rest: body } = takeClientRef(req.body);
    const { created, result } = await createOnce({
      userId,
      clientRef,
      kind: "cruise",
      payload: body,
      create: (claim) => createCruise(userId, body, Boolean(req.apiToken), claim),
      replay: async (id) => {
        const cruise = await prisma.cruise.findFirst({
          where: { id, userId },
          include: CRUISE_INCLUDE,
        });
        return cruise && { cruise };
      },
    });

    // Reading the same confirmation twice is a normal thing to do — a forward,
    // a second copy in the inbox. Answering it with a 500 from a unique-index
    // violation would read as "the import is broken"; 409 says what actually
    // happened, and the importer counts it instead of creating a twin.
    if ("alreadyImported" in result) {
      res.status(409).json({
        success: false,
        error: "already_imported",
        data: { id: result.alreadyImported },
      });
      return;
    }

    if (created) {
      // Await the recalc (was fire-and-forget). Its $transaction on
      // user_achievement rows must commit before the response returns — a
      // leaked, un-awaited transaction outlived the request and deadlocked
      // (40P01) against the next mutation or the test teardown cascade, and
      // could silently drop an achievement update on a rapid double-mutation
      // for one user. Mirrors the awaited try/catch in flights.ts.
      try {
        await checkAndUpdateAchievements(userId);
      } catch (achErr) {
        logger.error({
          operation: "cruise_achievement_check_failed",
          error: achErr instanceof Error ? achErr.message : achErr,
        });
      }
      logger.info({ operation: "cruise_create", cruiseId: result.cruise.id, userId });
    }
    res
      .status(created ? 201 : 200)
      .json({ success: true, data: withCruiseCo2(withCruiseTimes(result.cruise)) });
  } catch (err) {
    next(err);
  }
}

router.post("/", createCruiseHandler);

async function createCruise(
  userId: string,
  body: unknown,
  viaToken: boolean,
  claim: ClaimClientRef
): Promise<
  { cruise: Awaited<ReturnType<typeof createCruiseRecord>> } | { alreadyImported: string }
> {
  const parsed = createCruiseSchema.safeParse(body);
  // The ZodError itself, not its `.message`: that is a JSON dump of the
  // issues, which the edit form used to print verbatim into a German page.
  // The error handler answers it with `code: VALIDATION_FAILED` + details.
  if (!parsed.success) throw parsed.error;

  const {
    stops,
    startDate,
    endDate,
    tripId,
    bookingId,
    status,
    companions,
    importBatchId,
    ...rest
  } = parsed.data;

  // Prisma enforces that the trip and booking EXIST, never whose they are —
  // so without this a cruise could be filed under a stranger's trip and
  // would show up on their timeline (AUD-038).
  await assertReferencesOwned(userId, { tripId, bookingId });
  const documentIds = await takeDocumentIds(userId, body);

  // A batch id means "this came from an import". It is client-supplied, so
  // ownership is checked here — otherwise it is a handle into someone
  // else's undo history. An unrecognised one is dropped rather than
  // refused: the cruise the user asked for matters more than the record of
  // where it came from.
  let batchId: string | null = null;
  if (importBatchId) {
    const batch = await prisma.importBatch.findFirst({
      where: { id: importBatchId, userId, domain: "cruise" },
      select: { id: true },
    });
    batchId = batch?.id ?? null;
  }
  // Derived here, not by the caller: what counts as "the same cruise" is a
  // rule about the data, and every client restating it would be a rule with
  // several versions.
  const externalRef = batchId
    ? cruiseExternalRef({
        bookingReference: rest.bookingReference,
        shipNameOverride: rest.shipNameOverride,
        cruiseLine: rest.cruiseLine,
        startDate,
      })
    : null;

  if (externalRef) {
    const existing = await prisma.cruise.findFirst({
      where: { userId, externalRef },
      select: { id: true },
    });
    // Nothing created, so the key stays unspent: a repeat asks again.
    if (existing) return { alreadyImported: existing.id };
  }

  // Everything from status derivation to leg recompute lives in
  // `services/cruise/createCruise.ts`, shared with the spreadsheet import.
  // The key and the documents commit with the cruise (forgejo#283).
  const cruise = await createCruiseRecord(
    userId,
    { ...rest, stops, startDate, endDate, tripId, bookingId, status, companions },
    {
      importBatchId: batchId,
      externalRef,
      request: { userId, viaToken },
      inTx: async (tx, id) => {
        await claim(tx, id);
        await fileReceipts(tx, userId, documentIds, { type: "cruise", id });
      },
    }
  );
  return { cruise };
}

export async function updateCruiseHandler(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const userId = requireUser(req);
    const existing = await prisma.cruise.findFirst({ where: { id: req.params.id, userId } });
    if (!existing) throw new AppError("Cruise not found", 404);

    const parsed = updateCruiseSchema.safeParse(req.body);
    if (!parsed.success) throw parsed.error;
    // Re-linking is a write too — see the create path (AUD-038).
    await assertReferencesOwned(userId, parsed.data);

    const { stops, startDate, endDate, status: requestedStatus, companions, ...rest } = parsed.data;

    // A resent day keeps the stored anchor (see `keepStoredDay`).
    const nextStartDate = keepStoredDay(
      startDate === undefined ? undefined : startDate ? new Date(startDate) : null,
      existing.startDate
    );
    const nextEndDate = keepStoredDay(
      endDate === undefined ? undefined : endDate ? new Date(endDate) : null,
      existing.endDate
    );

    // The MERGED state, not the payload. `createCruiseSchema` refuses an end
    // before a start; the update schema saw only the fields that arrived, so
    // the same full date swap that a POST rejected with 400 was accepted by a
    // PATCH with 200 — and so was a one-sided end moved behind an untouched
    // start (AUD-088). Checked BEFORE any mutation, so a refused update
    // changes nothing at all.
    const finalStartDate = nextStartDate !== undefined ? nextStartDate : existing.startDate;
    const finalEndDate = nextEndDate !== undefined ? nextEndDate : existing.endDate;
    if (
      finalStartDate !== null &&
      finalEndDate !== null &&
      finalEndDate.getTime() < finalStartDate.getTime()
    ) {
      throw new AppError("endDate must not precede startDate", 400, "VALIDATION_FAILED");
    }

    // A batch id is client-supplied and is a handle into an import's undo
    // history, so it needs the same ownership and domain check the create path
    // already does. Without it a user could file their cruise under a
    // STRANGER's import run: the other account's import list then counted a
    // cruise it could not show, because its own content query correctly
    // filtered it out (AUD-090).
    if (rest.importBatchId !== undefined && rest.importBatchId !== null) {
      const batch = await prisma.importBatch.findFirst({
        where: { id: rest.importBatchId, userId, domain: "cruise" },
        select: { id: true },
      });
      // Dropped rather than refused, exactly as on create: the edit the user
      // asked for matters more than the record of where the row came from.
      rest.importBatchId = batch?.id ?? null;
    }

    // The status field is a client-sent HINT, not the source of truth (spec
    // 2026-07-17-status-from-dates). Derive from the FINAL start/end values —
    // an update may move dates without sending status, or send status
    // without moving dates — merged with the existing row's stored dates.
    const isRequestedPassthrough =
      requestedStatus !== undefined &&
      (CRUISE_PASSTHROUGH as readonly string[]).includes(requestedStatus);
    const currentIsPassthrough = (CRUISE_PASSTHROUGH as readonly string[]).includes(
      existing.status
    );
    let effectiveStatus: string | undefined;
    if (isRequestedPassthrough) {
      // Passthrough statuses are always assigned verbatim.
      effectiveStatus = requestedStatus;
    } else if (requestedStatus === undefined && currentIsPassthrough) {
      // Stored status is passthrough and no status field arrived — leave it
      // alone. A bare date edit must never pull a cancelled/historical
      // cruise back into the derived scheduled/in_progress/flown lifecycle.
      effectiveStatus = undefined;
    } else {
      effectiveStatus = deriveCruiseStatus({
        startDate: finalStartDate,
        endDate: finalEndDate,
        current: requestedStatus ?? existing.status,
        now: await dayAnchorNowFor(userId),
      });
    }

    // ADR 0002 phase 2 dual-write from the MERGED cruise, resolved before the
    // transaction so a refused stop time changes nothing.
    const dayColumns = await cruiseDayColumns({
      startDate: finalStartDate,
      endDate: finalEndDate,
      departurePortId:
        rest.departurePortId !== undefined ? rest.departurePortId : existing.departurePortId,
      arrivalPortId: rest.arrivalPortId !== undefined ? rest.arrivalPortId : existing.arrivalPortId,
    });
    const stopTimes = stops
      ? await stopColumnsFromRequest(stops, { userId, viaToken: Boolean(req.apiToken) })
      : [];

    // Replace rather than append — an update always carries the FULL
    // companion list for the cruise, so stale links must go. Resolution
    // itself (find-or-create against Companion) is idempotent and safe to
    // run here, outside any transaction — same reasoning as the create
    // handler. The actual link replacement is deferred and run together
    // with the `cruise.update` call below inside one `prisma.$transaction`,
    // so a failure between the two never leaves the legacy array and
    // `companionLinks` disagreeing (undefined here means "untouched": the
    // companions field was not part of this update at all).
    let resolvedCompanionsForUpdate: { id: string; displayName: string }[] | undefined;
    if (companions !== undefined) {
      resolvedCompanionsForUpdate = await resolveCompanions(userId, companions);
    }

    // FX snapshot (#267), from the MERGED (existing + incoming) state and
    // compared with the STORED one — the edit dialog sends price, currency and
    // date on every save, so "was it sent" re-snapshotted a cabin change and a
    // failed lookup wiped a good rate (2026-09-26). See `fx/refreshOnEdit.ts`.
    const fx = await refreshFxOnEdit(
      { ...existing, amount: existing.price, date: existing.startDate },
      {
        amount: rest.price !== undefined ? rest.price : existing.price,
        currency: rest.currency !== undefined ? rest.currency : existing.currency,
        date: finalStartDate,
      },
      await getBaseCurrency(userId),
      { cruiseId: existing.id, userId }
    );
    const fxColumns = fx.columns;

    // Sea routing runs before the transaction opens (forgejo#346). The
    // itinerary is the merged one: the request's where it sent it, else stored.
    const portsChangedEarly = "departurePortId" in parsed.data || "arrivalPortId" in parsed.data;
    const legDistances =
      stops !== undefined || portsChangedEarly
        ? await precomputeLegDistances({
            kind: rest.kind ?? existing.kind,
            departurePortId:
              rest.departurePortId !== undefined ? rest.departurePortId : existing.departurePortId,
            arrivalPortId:
              rest.arrivalPortId !== undefined ? rest.arrivalPortId : existing.arrivalPortId,
            stopPortIds:
              stops !== undefined
                ? [...stops]
                    .sort((a, b) => a.dayNumber - b.dayNumber)
                    .flatMap((s) => (!s.isAtSea && s.portId != null ? [s.portId] : []))
                : (
                    await prisma.cruiseStop.findMany({
                      where: { cruiseId: existing.id, isAtSea: false, portId: { not: null } },
                      orderBy: CRUISE_STOP_ORDER_BY,
                      select: { portId: true },
                    })
                  ).flatMap((s) => (s.portId === null ? [] : [s.portId])),
          })
        : undefined;

    // Another ship: the resolved MMSI, its AIS positions and its AIS track were
    // the old ship's. A manual pick ("Schiff zuordnen …") stays.
    const shipChanged =
      existing.vesselMmsiSource !== "manual" &&
      existing.vesselMmsi !== null &&
      ((rest.shipId !== undefined && rest.shipId !== existing.shipId) ||
        (rest.shipNameOverride !== undefined &&
          rest.shipNameOverride !== existing.shipNameOverride));

    const updated = await prisma.$transaction(async (tx) => {
      const before = await shareSnapshot(tx, "cruise", existing.id);
      if (resolvedCompanionsForUpdate !== undefined) {
        await syncCompanionLinks(
          tx,
          "cruise",
          existing.id,
          resolvedCompanionsForUpdate.map((c) => c.id)
        );
      }

      await tx.cruise.update({
        where: { id: existing.id },
        data: {
          ...rest,
          ...fxColumns,
          status: effectiveStatus,
          startDate: nextStartDate,
          endDate: nextEndDate,
          ...dayColumns,
          ...(shipChanged && { vesselMmsi: null, vesselMmsiSource: null }),
          ...(resolvedCompanionsForUpdate !== undefined && {
            companions: resolvedCompanionsForUpdate.map((c) => c.displayName),
          }),
        },
      });
      // After the row update, which holds the cruise's lock (see `storeFix`).
      if (shipChanged) {
        await tx.vesselPositionFix.deleteMany({ where: { cruiseId: existing.id } });
        await tx.cruiseTrack.deleteMany({
          where: { cruiseId: existing.id, externalRef: CRUISE_AIS_TRACK_REF },
        });
      }

      if (stops !== undefined) {
        // Read BEFORE the delete: a client that does not know the all-aboard
        // field must not erase it (review C1, `stopCarryOver.ts`).
        const allAboard = carryOverAllAboard(
          stops,
          await tx.cruiseStop.findMany({
            where: { cruiseId: existing.id },
            select: {
              id: true,
              dayNumber: true,
              isAtSea: true,
              portId: true,
              unresolvedPortName: true,
              date: true,
              allAboardTime: true,
            },
          })
        );
        const oldStops = await tx.cruiseStop.findMany({
          where: { cruiseId: existing.id },
          select: {
            id: true,
            dayNumber: true,
            isAtSea: true,
            portId: true,
            unresolvedPortName: true,
          },
        });
        const savedLinks = await readStopLinks(
          tx,
          oldStops.map((s) => s.id)
        );
        await tx.cruiseStop.deleteMany({ where: { cruiseId: existing.id } });
        if (stops.length > 0) {
          const created = await tx.cruiseStop.createManyAndReturn({
            select: {
              id: true,
              dayNumber: true,
              isAtSea: true,
              portId: true,
              unresolvedPortName: true,
            },
            data: stops.map((s, index) => ({
              cruiseId: existing.id,
              portId: s.portId ?? null,
              dayNumber: s.dayNumber,
              position: s.position ?? index,
              isAtSea: s.isAtSea,
              ...stopTimes[index],
              excursionNote: s.excursionNote ?? null,
              allAboardTime: allAboard[index],
              unresolvedPortName: s.unresolvedPortName ?? null,
            })),
          });
          await restoreStopLinks(tx, savedLinks, pairStops(oldStops, created));
        }
      }

      // Legs span departure port → stops → arrival port, so a changed
      // departure/arrival port invalidates them just like changed stops.
      const portsChanged = "departurePortId" in parsed.data || "arrivalPortId" in parsed.data;
      if (stops !== undefined || portsChanged || shipChanged) {
        await recomputeLegsForCruise(existing.id, tx, legDistances);
      }
      await propagateWrite(tx, userId, "cruise", existing.id, before);

      return tx.cruise.findUniqueOrThrow({ where: { id: existing.id }, include: CRUISE_INCLUDE });
    });

    // Status derivation (spec 2026-07-17-status-from-dates) needs to read
    // the FINAL linked cruise, so recomputeTripStatus() runs AFTER the
    // transaction commits. Covers both a plain date/status edit on an
    // already-linked cruise AND a tripId move — recompute whichever of the
    // old/new trip the cruise was or is now linked to (both, if it moved).
    const oldTripId = existing.tripId;
    const newTripId = "tripId" in rest ? (rest.tripId ?? null) : oldTripId;
    const tripIdsToRecompute = new Set<string>();
    if (oldTripId) tripIdsToRecompute.add(oldTripId);
    if (newTripId) tripIdsToRecompute.add(newTripId);
    for (const id of tripIdsToRecompute) {
      await recomputeTripStatus(id);
    }

    // Await the recalc (was fire-and-forget). Its $transaction on
    // user_achievement rows must commit before the response returns — a
    // leaked, un-awaited transaction outlived the request and deadlocked
    // (40P01) against the next mutation or the test teardown cascade, and
    // could silently drop an achievement update on a rapid double-mutation
    // for one user. Mirrors the awaited try/catch in flights.ts.
    try {
      await checkAndUpdateAchievements(userId);
    } catch (achErr) {
      logger.error({
        operation: "cruise_achievement_check_failed",
        error: achErr instanceof Error ? achErr.message : achErr,
      });
    }

    // "keptStoredRate" / "lookupFailed": the rate could not be refreshed.
    res.json({
      success: true,
      data: withCruiseCo2(withCruiseTimes(updated)),
      fxSnapshot: fx.outcome,
    });
  } catch (err) {
    next(err);
  }
}

router.patch("/:id", updateCruiseHandler);

export async function deleteCruiseHandler(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const userId = requireUser(req);
    const existing = await prisma.cruise.findFirst({ where: { id: req.params.id, userId } });
    if (!existing) throw new AppError("Cruise not found", 404);
    await prisma.$transaction(async (tx) => {
      const gone = await shareSnapshot(tx, "cruise", existing.id);
      await tx.cruise.delete({ where: { id: existing.id } });
      await propagateDelete(tx, userId, gone);
      // The cruise stretched its trip's span; re-derived in the same
      // transaction, so a failure cannot leave it deleted and the trip stale.
      await restatusTrips([existing.tripId], tx);
    });
    // Badges are rechecked after the commit; that check logs and swallows.
    await recheckAchievements(userId, "cruise delete");
    res.status(204).send();
  } catch (err) {
    next(err);
  }
}

router.delete("/:id", deleteCruiseHandler);

export default router;
