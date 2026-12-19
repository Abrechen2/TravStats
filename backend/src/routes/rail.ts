import { operatorColumnsFor } from "../services/rail/inferredOperator";
import { Router, Response, NextFunction } from "express";
import { propagateWrite, shareSnapshot } from "../services/sharing/propagate";
import type { z } from "zod";

import { prisma, type DbTransaction } from "../db";
import { Prisma } from "../prisma";
import { authenticate, requireWriteScope, AuthRequest } from "../middleware/auth";
import { railRouteLimiter } from "../middleware/railRouteLimiter";
import { rejectDemo } from "../middleware/demoGuard";
import { railCreationLimiter } from "../middleware/rateLimit";
import { AppError } from "../middleware/errorHandler";
import {
  createRailJourneySchema,
  strayFoldKey,
  railQuerySchema,
  updateRailJourneySchema,
  type RailQueryInput,
  type UpdateRailJourneyInput,
} from "../schemas/rail";
import {
  isTracedDistanceSource,
  mergeRailJourney,
  tracedDistanceSourceFor,
  withTracedDistance,
} from "../services/rail/railJourneyWrite";
import {
  readStoredLine,
  resolveEditedGeometry,
  resolveJourneyGeometry,
  tracedLengthKm,
  type JourneyGeometry,
} from "../services/rail/railGeometry";
import { editReport, reportOf, routeRailJourneyAgain } from "../services/rail/railRouteAgain";
import { resolveStationInput, withStationShortCodes } from "../services/rail/railStations";
import { bindConnection } from "../services/rail/railConnection";
import { restatusTrips } from "../services/trip/restatusTrips";
import { railYear } from "../shared/railCounting";
import {
  planCompanions,
  resolveCompanions,
  upsertPlannedCompanions,
} from "../services/companionService";
import { fxColumnsFor, getBaseCurrency } from "../services/fx/snapshot";
import { idsInLocalMonth, idsInLocalYear, type UtcWindow } from "../services/transport/localYear";
import { localDay } from "../shared/time/instant";
import { linkCompanions, replaceCompanionLinks } from "../services/transport/companionLinks";
import { fxColumnsOnEdit } from "../services/transport/fxOnEdit";
import { fileReceipts, takeDocumentIds } from "../services/documents/documentService";
import { assertReferencesOwned } from "../utils/ownedReferences";
import { findRailAndFlyFlight } from "../services/rail/railAndFly";
import { createOnce, takeClientRef, type ClaimClientRef } from "../services/sync/clientRef";
import logger from "../utils/logger";
import { railIdsCoveredBy } from "../services/loyalty/listFilters";
import { withRailCo2 } from "../services/co2/rideDto";
import { withRailDetailTimes, withRailTimes } from "../services/rail/timesDto";
import { railRouterMissing, withGeometryReason } from "../services/rail/noRouter";
import { RAIL_SOURCE_INCLUDE, withRailSource } from "../services/rail/railSource";
import {
  readLogbookPage,
  STATION_GROUP_BY,
  STATION_GROUP_ORDER,
  summariseStationGroups,
} from "../services/transport/logbookPage";
import { deleteTransportEntry } from "../services/transport/deleteEntry";

/**
 * Rail journeys — one row per train ride (spec
 * docs/superpowers/specs/2026-09-25-rail-domain.md). Enveloped family, as ADR
 * 0001 asks of a new domain.
 *
 * The endpoints stay reachable whatever the instance beta switch says; the
 * switch hides the UI, it is not an authorisation boundary.
 */

/** What a journey carries when read — list rows and a single row alike. */
export const RAIL_INCLUDE = {
  trip: { select: { id: true, name: true, color: true } },
  // Read for the short code only; the row goes out flat (withStationShortCodes).
  depStation: { select: { shortCode: true } },
  arrStation: { select: { shortCode: true } },
  // The flight a Rail&Fly ticket feeds (owner ruling 2026-11-05); the flight
  // page reads the same link the other way (`railAndFlyRides`).
  railAndFlyFlight: {
    select: {
      id: true,
      flightNumber: true,
      depIata: true,
      arrIata: true,
      departureTime: true,
    },
  },
  // The originals filed with the ride, read as its `source` (withRailSource).
  ...RAIL_SOURCE_INCLUDE,
} satisfies Prisma.RailJourneyInclude;

/**
 * A single journey also carries its booking and that booking's other legs, so
 * the detail page can show the connection it is part of. Only the fields a
 * leg list needs — the legs are links, not copies.
 */
export const RAIL_DETAIL_INCLUDE = {
  ...RAIL_INCLUDE,
  booking: {
    select: {
      id: true,
      pnr: true,
      railJourneys: {
        select: {
          id: true,
          depStationName: true,
          arrStationName: true,
          departureTime: true,
          arrivalTime: true,
          depTimezone: true,
          arrTimezone: true,
          depPrecision: true,
          arrPrecision: true,
          actualDepartureTime: true,
          actualArrivalTime: true,
          trainCategory: true,
          trainNumber: true,
          status: true,
          // The connection view (forgejo#234, #235): which station each end
          // is, to tell a change of stations; the seat a leg holds; and the
          // user's "tight" mark on the leg arriving at a change.
          depStationId: true,
          arrStationId: true,
          // With the ids and names, the three things the server's
          // `sameStation` reads — the web mirrors that rule exactly.
          depLat: true,
          depLon: true,
          arrLat: true,
          arrLon: true,
          travelClass: true,
          coach: true,
          seat: true,
          bookingReference: true,
          tightConnection: true,
        },
        orderBy: [{ departureTime: "asc" }, { id: "asc" }],
      },
    },
  },
} satisfies Prisma.RailJourneyInclude;

const DEFAULT_LIMIT = 100;

const SORT_COLUMN: Record<
  RailQueryInput["sort"],
  keyof Prisma.RailJourneyOrderByWithRelationInput
> = {
  departure: "departureTime",
  distance: "distanceKm",
  created: "createdAt",
};

/** Only the distance can be empty; an unmeasured row sorts last either way. */
function primaryOrder(query: RailQueryInput): Prisma.RailJourneyOrderByWithRelationInput {
  const column = SORT_COLUMN[query.sort];
  return column === "distanceKm"
    ? { distanceKm: { sort: query.order, nulls: "last" } }
    : { [column]: query.order };
}

/** A misspelt `…Fold` is refused, not dropped — see `strayFoldKey`. */
function refuseStrayFold(body: unknown): void {
  const key = strayFoldKey(body);
  if (key) throw new AppError(`Unknown field ${key}`, 400, "RAIL_INVALID_INPUT", key);
}
const router = Router();
router.use(authenticate);
// Method-aware: GET passes through, so read-only tokens keep read access.
router.use(requireWriteScope);

/**
 * A refused write body as a stable code plus the first offending field
 * (`departureStation`, not `departureStation.lat`) — the form maps both to
 * its own sentence in the reader's language; the Zod prose is for the log.
 */
function invalidInput(error: z.ZodError): AppError {
  const field = error.issues[0]?.path[0];
  return new AppError(
    error.message,
    400,
    "RAIL_INVALID_INPUT",
    typeof field === "string" ? field : undefined
  );
}

const requireUser = (req: AuthRequest): string => {
  if (!req.userId) throw new AppError("Not authenticated", 401);
  return req.userId;
};

/** The farthest a station clock runs from UTC: UTC+14 ahead, UTC−12 behind. */

/**
 * The rides that left in `year` on their departure station's calendar
 * (review 2026-09-26, finding 8) — the rule `railYear` in
 * `shared/railCounting.ts` already applies to the statistics. The list used
 * UTC, so a ride leaving Berlin at 00:30 on 1 January was filed under the
 * year before. The year is derived per row, so it cannot be one SQL range:
 * the widest UTC window any zone could put in that year is read (ids and
 * clocks only), the rule picks the rows, and the list query takes their ids.
 */
async function idsDepartingInYear(userId: string, year: number, month?: number): Promise<string[]> {
  const fetchRows = (window: UtcWindow) =>
    prisma.railJourney.findMany({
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
    railYear({ ...r, arrivalTime: null, arrTimezone: null })
  );
}

/**
 * The `where` behind the logbook's filters. Exported so the journey list
 * (`rail/journeys.ts`, forgejo#187) asks the same question as this leg list.
 */
export async function buildRailWhere(
  query: Pick<RailQueryInput, "status" | "q" | "year" | "month" | "tripId" | "membershipId">,
  userId: string
): Promise<Prisma.RailJourneyWhereInput> {
  const statuses = query.status === undefined ? undefined : [query.status].flat();
  const q = query.q;
  return {
    userId,
    ...(statuses && { status: { in: statuses } }),
    ...(query.tripId && { tripId: query.tripId }),
    ...(query.year !== undefined && {
      id: { in: await idsDepartingInYear(userId, query.year, query.month) },
    }),
    // The card's rides, AND-ed with the year above: two `id` clauses, so the
    // second goes through AND rather than overwriting the first.
    ...(query.membershipId !== undefined && {
      AND: [{ id: { in: await railIdsCoveredBy(userId, query.membershipId) } }],
    }),
    ...(q && {
      OR: (
        [
          "operator",
          "trainCategory",
          "trainNumber",
          "depStationName",
          "arrStationName",
          "bookingReference",
        ] as const
      ).map((field) => ({ [field]: { contains: q, mode: "insensitive" as const } })),
    }),
  };
}

// One page of the logbook. Every sort key is a column, so the bound goes into
// the query; `id` breaks ties, because neither the departure nor the distance
// is unique and a page boundary on a tie would skip or repeat a row.
router.get("/", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    const parsed = railQuerySchema.safeParse(req.query);
    if (!parsed.success) throw new AppError(parsed.error.message, 400);
    const query = parsed.data;
    const limit = query.limit ?? DEFAULT_LIMIT;
    const offset = query.offset ?? 0;
    const where = await buildRailWhere(query, userId);
    const routerMissing = await railRouterMissing();

    res.json(
      await readLogbookPage(
        {
          count: () => prisma.railJourney.count({ where }),
          page: () =>
            prisma.railJourney.findMany({
              where,
              include: RAIL_INCLUDE,
              // Hidden via-stops are read on the detail only (forgejo#449).
              omit: { viaStops: true },
              orderBy: [primaryOrder(query), { id: query.order }],
              take: limit,
              skip: offset,
            }),
          // The summary strip counts the whole filtered list, not this page.
          summarised: () =>
            prisma.railJourney.groupBy({
              by: [...STATION_GROUP_BY],
              where,
              _count: { _all: true },
              orderBy: [...STATION_GROUP_ORDER],
            }),
        },
        {
          limit,
          offset,
          mapRow: (j) =>
            withGeometryReason(
              withRailSource(withStationShortCodes(withRailCo2(withRailTimes(j)))),
              routerMissing
            ),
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
    const journey = await prisma.railJourney.findFirst({
      where: { id: req.params.id, userId },
      include: RAIL_DETAIL_INCLUDE,
    });
    if (!journey) throw new AppError("Rail journey not found", 404);
    res.json({
      success: true,
      data: withGeometryReason(
        withRailSource(withStationShortCodes(withRailCo2(withRailDetailTimes(journey)))),
        await railRouterMissing()
      ),
    });
  } catch (err) {
    next(err);
  }
});

/** Everything but the derived columns, companions and FX, which the handlers own. */
function plainColumns(
  input: UpdateRailJourneyInput
): Omit<
  UpdateRailJourneyInput,
  | "departureStation"
  | "arrivalStation"
  | "departureLocal"
  | "arrivalLocal"
  | "departureFold"
  | "arrivalFold"
  | "distanceKm"
  | "status"
  | "companions"
  | "lookup"
  | "viaStops"
> {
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
    lookup: _lookup,
    viaStops: _viaStops,
    ...rest
  } = input;
  return rest;
}

/** The via-stops column of a write: absent leaves it, null or [] clears it (SQL NULL). */
function viaStopsColumn(
  viaStops: UpdateRailJourneyInput["viaStops"]
): Pick<Prisma.RailJourneyUncheckedUpdateInput, "viaStops"> {
  if (viaStops === undefined) return {};
  return {
    viaStops:
      viaStops === null || viaStops.length === 0
        ? Prisma.DbNull
        : (viaStops as unknown as Prisma.InputJsonValue),
  };
}

/** Catalogue picks resolved to the catalogue's position, code and country. */
async function withResolvedStations(
  input: UpdateRailJourneyInput
): Promise<UpdateRailJourneyInput> {
  return {
    ...input,
    ...(input.departureStation && {
      departureStation: await resolveStationInput(input.departureStation),
    }),
    ...(input.arrivalStation && {
      arrivalStation: await resolveStationInput(input.arrivalStation),
    }),
  };
}

/** The geometry columns of a write; the null line is SQL NULL, not JSON null. */
function geometryColumns(
  lookup: { provider: string | null; ref: string | null },
  geo: { geometry: JourneyGeometry["geometry"]; geometrySource: string }
): Prisma.RailJourneyUncheckedUpdateInput {
  return {
    lookupProvider: lookup.provider,
    lookupRef: lookup.ref,
    geometry:
      geo.geometry === null ? Prisma.DbNull : (geo.geometry as unknown as Prisma.InputJsonValue),
    geometrySource: geo.geometrySource,
  };
}

router.post(
  "/",
  railCreationLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const userId = requireUser(req);
      // An outbox replay carries the key it minted (forgejo#283): a repeat
      // answers the journey the first POST made, 200 instead of 201.
      const { clientRef, rest: body } = takeClientRef(req.body);
      const { created, result } = await createRailRideOnce(userId, body, clientRef);
      res.status(created ? 201 : 200).json({ success: true, ...result });
    } catch (err) {
      next(err);
    }
  }
);

/**
 * The create behind POST /rail, callable from a service: the inbox's
 * `convert` answer files its ride through it so a flight turned into a train
 * passes every write rule a typed-in train does.
 */
export function createRailRideOnce(
  userId: string,
  body: unknown,
  clientRef: string | null,
  options: CreateRailRideOptions = {}
) {
  return createOnce({
    userId,
    clientRef,
    kind: "rail",
    payload: body,
    create: (claim) => createRailRide(userId, body, claim, options),
    replay: (id) => replayRailRide(userId, id),
  });
}

interface CreateRailRideOptions {
  /** A ride made FROM a flight (the inbox's convert answer) is not a Rail&Fly ticket. */
  skipRailAndFly?: boolean;
}

/**
 * A rail ride ready to be written: everything slow or external (station
 * resolution, geometry, FX, validation, the Rail&Fly match) is done, and
 * `write` is the database part only, to run inside the caller's transaction.
 */
export interface PreparedRailRide {
  write: (tx: DbTransaction, claim?: ClaimClientRef) => Promise<RailRideRow>;
  result: (journey: RailRideRow) => {
    data: ReturnType<typeof withRailSource>;
    meta: { geometry: ReturnType<typeof reportOf> };
  };
}
type RailRideRow = Prisma.RailJourneyGetPayload<{ include: typeof RAIL_INCLUDE }>;

export async function prepareRailRide(
  userId: string,
  body: unknown,
  options: CreateRailRideOptions = {}
): Promise<PreparedRailRide> {
  refuseStrayFold(body);
  const parsed = createRailJourneySchema.safeParse(body);
  if (!parsed.success) throw invalidInput(parsed.error);
  const { connectsFrom, railAndFly, ...input } = parsed.data;
  // Prisma proves a trip or booking EXISTS, never whose it is (AUD-038).
  await assertReferencesOwned(userId, { tripId: input.tripId, bookingId: input.bookingId });
  const documentIds = await takeDocumentIds(userId, body);

  const merged = mergeRailJourney(null, await withResolvedStations(input));
  const lookup = { provider: input.lookup?.provider ?? null, ref: input.lookup?.ref ?? null };
  const geo = await resolveJourneyGeometry({
    lookupProvider: lookup.provider,
    lookupRef: lookup.ref,
    dep: { lat: merged.depLat, lon: merged.depLon },
    arr: { lat: merged.arrLat, lon: merged.arrLon },
    via: input.viaStops ?? [],
    transitMode: input.transitMode,
  });
  const state = withTracedDistance(merged, geo.geometry && tracedLengthKm(geo.geometry));
  const plannedCompanions = planCompanions(input.companions ?? []);
  const fxColumns = await fxColumnsFor(
    { amount: input.price, currency: input.currency, date: state.departureTime },
    await getBaseCurrency(userId)
  );

  // Rail&Fly: a train ride with a ticket behind it is tied to the flight it
  // feeds. Decided before the create, so the link is part of the one insert.
  const hasTicket = documentIds.length > 0 || Boolean(input.bookingReference);
  const railAndFlyFlightId =
    !options.skipRailAndFly &&
    railAndFly !== false &&
    (input.transitMode ?? "rail") === "rail" &&
    hasTicket
      ? await findRailAndFlyFlight(userId, {
          tripId: input.tripId ?? null,
          departureTime: state.departureTime,
          depLat: state.depLat,
          depLon: state.depLon,
          arrLat: state.arrLat,
          arrLon: state.arrLon,
        })
      : null;

  const write = async (tx: DbTransaction, claim: ClaimClientRef = async () => {}) => {
    // Bound inside the transaction, so a failed create leaves the previous
    // leg without the booking it was given for this one.
    const link = connectsFrom ? await bindConnection(tx, userId, connectsFrom) : null;
    const created = await tx.railJourney.create({
      data: {
        ...plainColumns(input),
        // After plainColumns: an inferred operator replaces the blank one.
        ...operatorColumnsFor(input.operator ?? null, {
          trainCategory: input.trainCategory,
          trainNumber: input.trainNumber,
          ...state,
        }),
        ...state,
        ...fxColumns,
        ...(geometryColumns(lookup, geo) as Prisma.RailJourneyUncheckedCreateInput),
        ...(viaStopsColumn(input.viaStops) as Prisma.RailJourneyUncheckedCreateInput),
        railAndFlyFlightId,
        railAndFlyOptOut: Boolean(options.skipRailAndFly) || railAndFly === false,
        ...(link && {
          bookingId: link.bookingId,
          tripId: input.tripId !== undefined ? input.tripId : link.tripId,
        }),
        userId,
        companions: plannedCompanions.map((c) => c.displayName),
      },
    });
    // Upserted here, inside the transaction: the preparation above writes nothing.
    const companions = await upsertPlannedCompanions(tx, userId, plannedCompanions);
    await linkCompanions(tx.railJourneyCompanion, "railJourneyId", created.id, companions);
    await propagateWrite(tx, userId, "rail", created.id);
    await claim(tx, created.id);
    // Filed inside the create: filed after the commit, a failure left the ride
    // without its receipt and the spent client-ref claim kept the outbox
    // replay from ever filing it.
    await fileReceipts(tx, userId, documentIds, { type: "railJourney", id: created.id });
    await restatusTrips([created.tripId], tx);
    return tx.railJourney.findUniqueOrThrow({
      where: { id: created.id },
      include: RAIL_INCLUDE,
    });
  };

  return {
    write,
    result: (journey) => {
      logger.info({ operation: "rail_journey_create", railJourneyId: journey.id, userId });
      return {
        data: withRailSource(withStationShortCodes(withRailCo2(withRailTimes(journey)))),
        meta: { geometry: reportOf(geo) },
      };
    },
  };
}

async function createRailRide(
  userId: string,
  body: unknown,
  claim: ClaimClientRef,
  options: CreateRailRideOptions = {}
) {
  const prepared = await prepareRailRide(userId, body, options);
  const journey = await prisma.$transaction((tx) => prepared.write(tx, claim));
  return prepared.result(journey);
}

/**
 * A repeat create's answer: the journey as the create answered it. The line
 * was resolved by the first request, so the report says `unchanged` with the
 * stored source — nothing was looked up this time.
 */
async function replayRailRide(userId: string, id: string) {
  const journey = await prisma.railJourney.findFirst({
    where: { id, userId },
    include: RAIL_INCLUDE,
  });
  if (!journey) return null;
  return {
    data: withRailSource(withStationShortCodes(withRailCo2(withRailTimes(journey)))),
    meta: { geometry: editReport({ kind: "unchanged" }, journey.geometrySource) },
  };
}

/** Re-fetch the line without editing the recorded journey (#364). */
router.post(
  "/:id/route",
  railRouteLimiter,
  rejectDemo,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const userId = requireUser(req);
      const routed = await routeRailJourneyAgain(userId, req.params.id);
      if (!routed) throw new AppError("Rail journey not found", 404);
      const journey = await prisma.railJourney.findFirstOrThrow({
        where: { id: routed.id, userId },
        include: RAIL_INCLUDE,
      });
      res.json({
        success: true,
        data: withRailSource(withStationShortCodes(withRailCo2(withRailTimes(journey)))),
        meta: { geometry: routed.report },
      });
    } catch (err) {
      next(err);
    }
  }
);

export async function updateRailHandler(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const userId = requireUser(req);
    const existing = await prisma.railJourney.findFirst({ where: { id: req.params.id, userId } });
    if (!existing) throw new AppError("Rail journey not found", 404);

    refuseStrayFold(req.body);
    const parsed = updateRailJourneySchema.safeParse(req.body);
    if (!parsed.success) throw invalidInput(parsed.error);
    const input = parsed.data;
    await assertReferencesOwned(userId, { tripId: input.tripId, bookingId: input.bookingId });

    // The MERGED state, so a one-field PATCH is checked against the stored
    // rest (an arrival moved behind an untouched departure is refused here).
    const merged = mergeRailJourney(existing, await withResolvedStations(input));

    // The line is fetched again only when what it depends on actually moved
    // (resolveEditedGeometry) — the form sends both stations and the match on
    // every save, so their presence in the body says nothing.
    const lookup =
      input.lookup !== undefined
        ? { provider: input.lookup?.provider ?? null, ref: input.lookup?.ref ?? null }
        : { provider: existing.lookupProvider, ref: existing.lookupRef };
    const edit = await resolveEditedGeometry(existing, {
      lookup,
      dep: { lat: merged.depLat, lon: merged.depLon },
      arr: { lat: merged.arrLat, lon: merged.arrLon },
      transitMode: input.transitMode ?? existing.transitMode,
      // Absent keeps the stored list; null and [] clear it.
      ...(input.viaStops !== undefined && { via: input.viaStops ?? [] }),
    });
    const written =
      edit.kind === "unchanged"
        ? null
        : edit.kind === "kept"
          ? { geometry: edit.line, geometrySource: edit.geometrySource }
          : edit.geo;
    const line = written ? written.geometry : readStoredLine(existing.geometry);
    // An untouched line keeps the length it was stored with — a converted
    // roadtrip leg carries the roadtrip's own figure, not its coarse polyline's.
    const tracedKm =
      edit.kind === "unchanged" &&
      isTracedDistanceSource(existing.distanceSource) &&
      existing.distanceKm !== null
        ? existing.distanceKm
        : line && tracedLengthKm(line);
    const state = withTracedDistance(
      merged,
      tracedKm,
      tracedDistanceSourceFor(written ? written.geometrySource : existing.geometrySource)
    );

    const resolved =
      input.companions === undefined
        ? undefined
        : await resolveCompanions(userId, input.companions);
    const fxColumns = await fxColumnsOnEdit(userId, input, existing, state.departureTime);

    const journey = await prisma.$transaction(async (tx) => {
      const before = await shareSnapshot(tx, "rail", existing.id);
      if (resolved !== undefined) {
        await replaceCompanionLinks(
          tx.railJourneyCompanion,
          "railJourneyId",
          existing.id,
          resolved
        );
      }
      await tx.railJourney.update({
        where: { id: existing.id },
        data: {
          ...plainColumns(input),
          ...operatorColumnsFor(
            input.operator,
            {
              trainCategory:
                input.trainCategory === undefined ? existing.trainCategory : input.trainCategory,
              trainNumber:
                input.trainNumber === undefined ? existing.trainNumber : input.trainNumber,
              ...state,
            },
            { operator: existing.operator, operatorSource: existing.operatorSource }
          ),
          ...state,
          ...fxColumns,
          ...(written && geometryColumns(lookup, written)),
          ...viaStopsColumn(input.viaStops),
          // New ends, new chance: a re-route miss recorded for the old ends no longer holds.
          ...(written && { rerouteMissReason: null, rerouteMissAt: null }),
          ...(resolved !== undefined && { companions: resolved.map((c) => c.displayName) }),
        },
      });
      await propagateWrite(tx, userId, "rail", existing.id, before);
      return tx.railJourney.findUniqueOrThrow({
        where: { id: existing.id },
        include: RAIL_INCLUDE,
      });
    });

    await restatusTrips([existing.tripId, journey.tripId]);
    res.json({
      success: true,
      data: withRailSource(withStationShortCodes(withRailCo2(withRailTimes(journey)))),
      meta: { geometry: editReport(edit, existing.geometrySource) },
    });
  } catch (err) {
    next(err);
  }
}

router.patch("/:id", updateRailHandler);

export async function deleteRailHandler(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const userId = requireUser(req);
    await deleteTransportEntry(
      {
        shareType: "rail",
        find: (id, owner) =>
          prisma.railJourney.findFirst({
            where: { id, userId: owner },
            select: { id: true, tripId: true },
          }),
        notFound: () => new AppError("Rail journey not found", 404),
        remove: async (tx, id) => {
          // share-exempt: deleteTransportEntry propagates the removal
          await tx.railJourney.delete({ where: { id } });
          return true;
        },
      },
      req.params.id,
      userId
    );
    res.status(204).send();
  } catch (err) {
    next(err);
  }
}

router.delete("/:id", deleteRailHandler);

export default router;
