/** Ferry crossings (dennis/TravStats forgejo#293). */
import { Router, Response, NextFunction } from "express";
import liveRoutes from "./ferry/live";
import { vesselRouter } from "./vessel/vesselRoutes";
import ticketRoutes from "./ferry/tickets";
import routingRoutes from "./ferry/routing";
import type { z } from "zod";

import { prisma } from "../db";
import { Prisma } from "../prisma";
import { authenticate, requireWriteScope, AuthRequest } from "../middleware/auth";
import { ferryCreationLimiter } from "../middleware/ferryCreationLimiter";
import { AppError } from "../middleware/errorHandler";
import {
  ferryQuerySchema,
  createFerryJourneySchema,
  strayFerryFoldKey,
  updateFerryJourneySchema,
  type FerryQueryInput,
  type UpdateFerryJourneyInput,
} from "../schemas/ferry";
import { mergeFerryJourney } from "../services/ferry/ferryJourneyWrite";
import { sameFerryEnds } from "../services/ferry/ferryGeometry";
import {
  hasStoredLine,
  routeCrossingIfStraight,
  syncFerryLeg,
  type CrossingRouteOutcome,
} from "../services/ferry/ferryRouting";
import { withFerryCo2 } from "../services/co2/rideDto";
import { withFerryTimes } from "../services/ferry/timesDto";
import { restatusTrips } from "../services/trip/restatusTrips";
import { propagateWrite, shareSnapshot, SHARE_TX_TIMEOUT_MS } from "../services/sharing/propagate";
import { ferryYear } from "../shared/ferryCounting";
import { resolveCompanions } from "../services/companionService";
import { fxColumnsFor, getBaseCurrency } from "../services/fx/snapshot";
import { idsInLocalMonth, idsInLocalYear, type UtcWindow } from "../services/transport/localYear";
import { localDay } from "../shared/time/instant";
import { linkCompanions, replaceCompanionLinks } from "../services/transport/companionLinks";
import { fxColumnsOnEdit } from "../services/transport/fxOnEdit";
import { fileReceipts, takeDocumentIds } from "../services/documents/documentService";
import { assertReferencesOwned } from "../utils/ownedReferences";
import logger from "../utils/logger";
import { createOnce, takeClientRef, type ClaimClientRef } from "../services/sync/clientRef";
import { requestedBaseVersion, sendVersionConflict } from "../services/sync/versionPrecondition";
import {
  readLogbookPage,
  STATION_GROUP_BY,
  STATION_GROUP_ORDER,
  summariseStationGroups,
} from "../services/transport/logbookPage";
import { deleteTransportEntry } from "../services/transport/deleteEntry";

export const FERRY_INCLUDE = {
  trip: { select: { id: true, name: true, color: true } },
} satisfies Prisma.FerryJourneyInclude;

const DEFAULT_LIMIT = 100;

const SORT_COLUMN: Record<
  FerryQueryInput["sort"],
  keyof Prisma.FerryJourneyOrderByWithRelationInput
> = {
  departure: "departureTime",
  distance: "distanceKm",
  created: "createdAt",
};

function primaryOrder(query: FerryQueryInput): Prisma.FerryJourneyOrderByWithRelationInput {
  const column = SORT_COLUMN[query.sort];
  return column === "distanceKm"
    ? { distanceKm: { sort: query.order, nulls: "last" } }
    : { [column]: query.order };
}

function refuseStrayFold(body: unknown): void {
  const key = strayFerryFoldKey(body);
  if (key) throw new AppError(`Unknown field ${key}`, 400, "FERRY_INVALID_INPUT", key);
}

function invalidInput(error: z.ZodError): AppError {
  const field = error.issues[0]?.path[0];
  return new AppError(
    error.message,
    400,
    "FERRY_INVALID_INPUT",
    typeof field === "string" ? field : undefined
  );
}

/** Thrown inside a write transaction when the version claim found no row to move. */
class FerryVersionMoved extends Error {}

/**
 * A claim that moved nothing: the crossing is gone (a racing delete — 404) or
 * at another version (409 with the crossing as it is now). Ferry has no sync
 * change log, so `changedFields` is null — "compare yourself" in the shared
 * shape. The 409 used to carry only `{error, code}`.
 */
async function answerMovedVersion(
  res: Response,
  userId: string,
  id: string,
  baseVersion: string
): Promise<void> {
  const current = await prisma.ferryJourney.findFirst({
    where: { id, userId },
    include: FERRY_INCLUDE,
  });
  if (!current) throw new AppError("Ferry ride not found", 404);
  sendVersionConflict(res, {
    entity: "ferry_journey",
    id,
    baseVersion,
    currentVersion: current.updatedAt.toISOString(),
    changedFields: null,
    current: JSON.parse(JSON.stringify(withFerryTimes(current))) as Record<string, unknown>,
  });
}

const requireUser = (req: AuthRequest): string => {
  if (!req.userId) throw new AppError("Not authenticated", 401);
  return req.userId;
};

async function idsDepartingInYear(userId: string, year: number, month?: number): Promise<string[]> {
  const fetchRows = (window: UtcWindow) =>
    prisma.ferryJourney.findMany({
      where: { userId, departureTime: window },
      select: { id: true, departureTime: true, depTimezone: true },
    });
  // `?month=` (a statistics year card): the same local day the year rule reads, cut to the month.
  if (month !== undefined) {
    return idsInLocalMonth(year, month, fetchRows, (r) =>
      localDay(r.departureTime, r.depTimezone ?? "UTC")
    );
  }
  return idsInLocalYear(year, fetchRows, (r) =>
    ferryYear({ ...r, arrivalTime: null, arrTimezone: null })
  );
}

export async function buildFerryWhere(
  query: Pick<FerryQueryInput, "status" | "q" | "year" | "month" | "tripId">,
  userId: string
): Promise<Prisma.FerryJourneyWhereInput> {
  const statuses = query.status === undefined ? undefined : [query.status].flat();
  const q = query.q;
  return {
    userId,
    ...(statuses && { status: { in: statuses } }),
    ...(query.tripId && { tripId: query.tripId }),
    ...(query.year !== undefined && {
      id: { in: await idsDepartingInYear(userId, query.year, query.month) },
    }),
    ...(q && {
      OR: (
        ["operator", "vesselName", "depStationName", "arrStationName", "bookingReference"] as const
      ).map((field) => ({ [field]: { contains: q, mode: "insensitive" as const } })),
    }),
  };
}

function plainColumns(input: UpdateFerryJourneyInput) {
  const {
    departureStation: _dep,
    arrivalStation: _arr,
    departureLocal: _depLocal,
    arrivalLocal: _arrLocal,
    departureFold: _depFold,
    arrivalFold: _arrFold,
    distanceKm: _distance,
    status: _status,
    companions: _companions,
    vesselMmsi: _mmsi,
    ...rest
  } = input;
  return rest;
}

const router = Router();
router.use(authenticate);
router.use(requireWriteScope);
router.use(ticketRoutes);
router.use(liveRoutes);
router.use(vesselRouter("ferry"));
router.use(routingRoutes);

router.get("/", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    const parsed = ferryQuerySchema.safeParse(req.query);
    if (!parsed.success) throw new AppError(parsed.error.message, 400);
    const query = parsed.data;
    const limit = query.limit ?? DEFAULT_LIMIT;
    const offset = query.offset ?? 0;
    const where = await buildFerryWhere(query, userId);
    // The summary reads operator and the two station names — the columns a ferry row shares.
    res.json(
      await readLogbookPage(
        {
          count: () => prisma.ferryJourney.count({ where }),
          page: () =>
            prisma.ferryJourney.findMany({
              where,
              include: FERRY_INCLUDE,
              orderBy: [primaryOrder(query), { id: query.order }],
              take: limit,
              skip: offset,
            }),
          // The summary strip counts the whole filtered list, not this page.
          summarised: () =>
            prisma.ferryJourney.groupBy({
              by: [...STATION_GROUP_BY],
              where,
              _count: { _all: true },
              orderBy: [...STATION_GROUP_ORDER],
            }),
        },
        {
          limit,
          offset,
          mapRow: (r) => withFerryCo2(withFerryTimes(r)),
          summarise: summariseStationGroups,
        }
      )
    );
  } catch (err) {
    next(err);
  }
});

router.get("/:id", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    const ride = await prisma.ferryJourney.findFirst({
      where: { id: req.params.id, userId },
      include: FERRY_INCLUDE,
    });
    if (!ride) throw new AppError("Ferry ride not found", 404);
    res.json({ success: true, data: withFerryCo2(withFerryTimes(ride)) });
  } catch (err) {
    next(err);
  }
});

export async function createFerryHandler(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const userId = requireUser(req);
    const { clientRef, rest: body } = takeClientRef(req.body);
    const { created, result } = await createOnce({
      userId,
      clientRef,
      kind: "ferry",
      payload: body,
      create: (claim) => createFerryRide(userId, body, claim),
      replay: async (id) => {
        const ride = await prisma.ferryJourney.findFirst({
          where: { id, userId },
          include: FERRY_INCLUDE,
        });
        // A replay routes nothing: the first request already did.
        return ride
          ? { ride: withFerryCo2(withFerryTimes(ride)), seaRoute: "unchanged" as const }
          : null;
      },
    });
    await restatusTrips([result.ride.tripId]);
    res
      .status(created ? 201 : 200)
      .json({ success: true, data: result.ride, meta: { seaRoute: result.seaRoute } });
  } catch (err) {
    next(err);
  }
}

router.post("/", ferryCreationLimiter, createFerryHandler);

const readRide = (id: string) =>
  prisma.ferryJourney.findUniqueOrThrow({ where: { id }, include: FERRY_INCLUDE });

async function createFerryRide(userId: string, body: unknown, claim: ClaimClientRef) {
  refuseStrayFold(body);
  const parsed = createFerryJourneySchema.safeParse(body);
  if (!parsed.success) throw invalidInput(parsed.error);
  const input = parsed.data;
  await assertReferencesOwned(userId, { tripId: input.tripId, bookingId: input.bookingId });
  const documentIds = await takeDocumentIds(userId, body);

  const state = mergeFerryJourney(null, input);
  const companions = await resolveCompanions(userId, input.companions ?? []);
  const fxColumns = await fxColumnsFor(
    { amount: input.price, currency: input.currency, date: state.departureTime },
    await getBaseCurrency(userId)
  );

  const ride = await prisma.$transaction(
    async (tx) => {
      const created = await tx.ferryJourney.create({
        data: {
          ...plainColumns(input),
          ...state,
          ...fxColumns,
          userId,
          companions: companions.map((c) => c.displayName),
        },
      });
      await linkCompanions(tx.ferryJourneyCompanion, "ferryJourneyId", created.id, companions);
      await claim(tx, created.id);
      // On a shared trip: copied to the other members (design 2026-10-09).
      await propagateWrite(tx, userId, "ferry", created.id);
      // Same call, same rollback as rail, bus and rental: a receipt filed
      // elsewhere in the meantime fails the create instead of dropping it.
      await fileReceipts(tx, userId, documentIds, { type: "ferryJourney", id: created.id });
      return tx.ferryJourney.findUniqueOrThrow({
        where: { id: created.id },
        include: FERRY_INCLUDE,
      });
    },
    { timeout: SHARE_TX_TIMEOUT_MS }
  );

  logger.info({ operation: "ferry_journey_create", ferryJourneyId: ride.id, userId });
  // A crossing follows the sea from the start, not after a button (forgejo#323).
  // `seaRoute` tells the client what that did — a failure is said, not hidden.
  const seaRoute = await routeCrossingIfStraight(userId, ride.id, "ferry_journey_create.route");
  return {
    ride: withFerryCo2(withFerryTimes(seaRoute === "routed" ? await readRide(ride.id) : ride)),
    seaRoute,
  };
}

export async function updateFerryHandler(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const userId = requireUser(req);
    const existing = await prisma.ferryJourney.findFirst({ where: { id: req.params.id, userId } });
    if (!existing) throw new AppError("Ferry ride not found", 404);
    refuseStrayFold(req.body);
    const baseVersion = requestedBaseVersion(req);
    const parsed = updateFerryJourneySchema.safeParse(req.body);
    if (!parsed.success) throw invalidInput(parsed.error);
    const input = parsed.data;
    if (existing.roadtripLegId && input.tripId !== undefined && input.tripId !== existing.tripId) {
      throw new AppError("Unlink the roadtrip leg before moving this crossing", 409);
    }
    await assertReferencesOwned(userId, { tripId: input.tripId, bookingId: input.bookingId });

    const state = mergeFerryJourney(existing, input);
    const terminalsMoved = !sameFerryEnds(existing, state);
    // Every write claims the version it was computed from. A client without a
    // precondition claims the row it was merged against: otherwise a sea route
    // committed in between would be overwritten with a stale chord distance.
    const claimVersion = baseVersion ?? existing.updatedAt.toISOString();
    // A stale client is answered by the version claim (409 with the current
    // record), not by a guard computed from a row it never saw.
    const staleClaim = new Date(claimVersion).getTime() !== existing.updatedAt.getTime();
    if (terminalsMoved && existing.roadtripLegId && !staleClaim)
      throw new AppError("Unlink the roadtrip leg before changing terminals", 409);
    const resolved =
      input.companions !== undefined
        ? await resolveCompanions(userId, input.companions)
        : undefined;
    const fxColumns = await fxColumnsOnEdit(userId, input, existing, state.departureTime);
    // A manual pick ("Schiff zuordnen …") stays until the user picks again.
    const vesselChanged =
      existing.vesselMmsiSource !== "manual" &&
      existing.vesselMmsi !== null &&
      ((input.vesselName !== undefined && (input.vesselName ?? null) !== existing.vesselName) ||
        (input.operator !== undefined && (input.operator ?? null) !== existing.operator));

    let ride;
    try {
      ride = await prisma.$transaction(
        async (tx) => {
          const before = await shareSnapshot(tx, "ferry", existing.id);
          // Claim the read version atomically inside the same transaction as the edit.
          const claimed = await tx.ferryJourney.updateMany({
            where: { id: existing.id, userId, updatedAt: new Date(claimVersion) },
            data: { updatedAt: new Date(Math.max(Date.now(), existing.updatedAt.getTime() + 1)) },
          });
          if (claimed.count !== 1) throw new FerryVersionMoved();
          if (resolved !== undefined) {
            await replaceCompanionLinks(
              tx.ferryJourneyCompanion,
              "ferryJourneyId",
              existing.id,
              resolved
            );
          }
          if (vesselChanged)
            await tx.vesselPositionFix.deleteMany({ where: { ferryJourneyId: existing.id } });
          await tx.ferryJourney.update({
            where: { id: existing.id },
            data: {
              ...plainColumns(input),
              // Another ship: the resolved MMSI and its positions were the old one's.
              ...(vesselChanged && { vesselMmsi: null, vesselMmsiSource: null }),
              ...state,
              ...(terminalsMoved && {
                geometry: Prisma.DbNull,
                geometrySource: "straight",
                manualScope: null,
              }),
              updatedAt: new Date(Math.max(Date.now(), existing.updatedAt.getTime() + 1)),
              ...fxColumns,
              ...(resolved !== undefined && { companions: resolved.map((c) => c.displayName) }),
            },
          });
          // Terminals unchanged here (a move under a linked leg is refused
          // above), so a leg the link accepted off the piers is kept, not refused.
          if (hasStoredLine(existing.geometrySource) && !terminalsMoved)
            await syncFerryLeg(tx, existing, { onMismatch: "keep" });
          await propagateWrite(tx, userId, "ferry", existing.id, before);
          return tx.ferryJourney.findUniqueOrThrow({
            where: { id: existing.id },
            include: FERRY_INCLUDE,
          });
        },
        { timeout: SHARE_TX_TIMEOUT_MS }
      );
    } catch (err) {
      if (!(err instanceof FerryVersionMoved)) throw err;
      await answerMovedVersion(res, userId, existing.id, claimVersion);
      return;
    }

    // New terminals, new sea line — the edit dropped the old one (forgejo#323).
    const seaRoute: CrossingRouteOutcome = terminalsMoved
      ? await routeCrossingIfStraight(userId, existing.id, "ferry_journey_update.route")
      : "unchanged";
    if (seaRoute === "routed") ride = await readRide(existing.id);
    await restatusTrips([existing.tripId, ride.tripId]);
    res.json({ success: true, data: withFerryCo2(withFerryTimes(ride)), meta: { seaRoute } });
  } catch (err) {
    next(err);
  }
}

router.patch("/:id", updateFerryHandler);

export async function deleteFerryHandler(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const userId = requireUser(req);
    let baseVersion: string | null = null;
    const outcome = await deleteTransportEntry(
      {
        shareType: "ferry",
        find: (id, owner) =>
          prisma.ferryJourney.findFirst({
            where: { id, userId: owner },
            select: { id: true, tripId: true },
          }),
        notFound: () => new AppError("Ferry ride not found", 404),
        remove: async (tx, id) => {
          // Read after the 404 check, as before: a bad version on a missing ride is a 404.
          baseVersion = requestedBaseVersion(req);
          // share-exempt: deleteTransportEntry propagates the removal
          const deleted = await tx.ferryJourney.deleteMany({
            where: {
              id,
              userId,
              ...(baseVersion === null ? {} : { updatedAt: new Date(baseVersion) }),
            },
          });
          return deleted.count === 1;
        },
      },
      req.params.id,
      userId,
      { timeout: SHARE_TX_TIMEOUT_MS }
    );
    if (outcome.kind === "missed") {
      // Only a base version can make a found row miss; without one it was a
      // racing delete, and the crossing is simply gone.
      if (baseVersion === null) throw new AppError("Ferry ride not found", 404);
      await answerMovedVersion(res, userId, outcome.id, baseVersion);
      return;
    }
    res.status(204).send();
  } catch (err) {
    next(err);
  }
}

router.delete("/:id", deleteFerryHandler);

export default router;
