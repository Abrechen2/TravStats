import { toDbDate } from "../../shared/time/localDate";
import { Router, Response, NextFunction } from "express";

import { prisma, type DbTransaction } from "../../db";
import { refuseTrackOverlap } from "../../services/travtrack/tourFromTrack/overlap";
import { resolveSpan } from "../../services/travtrack/range";
import { authenticate, requireWriteScope, AuthRequest } from "../../middleware/auth";
import { createRoadtripSchema } from "../../schemas/roadtrip";
import { assertTourOdometerOrder } from "../../services/tour/odometerOrder";
import { travelledKm } from "../../services/tour/tourDistance";
import { describeRoutingAvailability } from "../../services/tour/routing/resolveProvider";
import {
  STATION_DTO_SELECT,
  nightsOf,
  spanOf,
  stationCountries,
  toStationDto,
} from "../../services/roadtrip/roadtripSummary";
import { propagateWrite } from "../../services/sharing/propagate";
import { resolveTrip } from "../trips/resolveTrip";
import { toDto, toLegDto, ROUTE_SELECT } from "../trips/tourRoutes";
import logger from "../../utils/logger";
import { getCountryResolver } from "../../services/geo/countryFromCoordinates";
import stationRoutes from "./stations";
import photoRoutes from "./photos";
import companionRoutes from "./companion";
import { resolveRoadtrip } from "../../services/roadtrip/resolveRoadtrip";
import { EXPENSE_ORDER, EXPENSE_SELECT, toExpenseDto } from "../../services/expenses/expenseDto";
import { roadtripCosts } from "../../services/expenses/roadtripCosts";
import { getBaseCurrency } from "../../services/fx/snapshot";
import { roadtripProgress } from "../../utils/roadtripInsights/progress";
import { isoSpanDayFields, todayFor } from "../../services/entryDay/entryDay";
import { trackStartZones, workoutTimes } from "../../services/trips/workoutTimes";
import { loadRoadtripSummaries } from "../../services/roadtrip/roadtripList";

/**
 * Roadtrips (design 2026-09-24). A roadtrip is a `TripRoute` with
 * `kind = "roadtrip"`: this router owns only what is new — the list, the
 * detail with stations and their stays, creation, and the station list
 * (`./stations.ts`). Everything a roadtrip shares with a tour — legs,
 * routing, tracks, geometry, rename, delete — is served by the kind-agnostic
 * `/tours/:routeId/*` family, which is the point of one engine.
 *
 * Middleware is PER ROUTE, never `router.use()`: a router-level
 * `authenticate` mounted at `/api/v1` would swallow every later mount's
 * requests (the phase-1 bug that 401'd the public pairing endpoints).
 */
const router = Router();
// The phone's routes first: `/roadtrips/active` must not reach `/roadtrips/:id`.
router.use(companionRoutes);

/**
 * A figure summed over a tour's recordings, or null unless EVERY recording
 * carries it: two watches on one hike, one without a barometer, climbed more
 * than the one that measured — a partial sum passes a part off as the whole.
 */
function sumOverEvery(values: ReadonlyArray<number | null>): number | null {
  if (values.length === 0 || values.some((v) => v === null)) return null;
  return (values as number[]).reduce((sum, v) => sum + v, 0);
}

/** The instants a takeover's profile days cover. */
async function daySpanMs(userId: string, days: { fromDay: string; toDay: string }) {
  const r = await resolveSpan(userId, days);
  return { fromMs: r.from.getTime(), untilMs: r.to.getTime(), holes: r.holes };
}

/** GET /roadtrips — newest first by the span the stations cover. */
router.get(
  "/roadtrips",
  authenticate,
  requireWriteScope,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const [summaries, today] = await Promise.all([
        loadRoadtripSummaries(req.userId!),
        todayFor(req.userId!, req.header("x-client-zone") ?? null),
      ]);
      const roadtrips = summaries.map((r) => ({
        ...r,
        ...isoSpanDayFields(r.startDate as string | null, r.endDate as string | null, today),
      }));
      res.json({ roadtrips, today });
    } catch (error) {
      next(error);
    }
  }
);

/** POST /roadtrips — optionally inside a trip the caller owns. */
router.post(
  "/roadtrips",
  authenticate,
  requireWriteScope,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.userId!;
      const { tripId, trackSpan, ...body } = createRoadtripSchema.parse(req.body);
      assertTourOdometerOrder(null, body);
      if (tripId != null) await resolveTrip(userId, tripId);

      const last = await prisma.tripRoute.findFirst({
        where: { userId, tripId: tripId ?? null },
        orderBy: { orderIdx: "desc" },
        select: { orderIdx: true },
      });
      const write = async (db: DbTransaction) => {
        // A takeover over days a "Tour aus Track" ride already holds is the same ride twice.
        if (trackSpan)
          await refuseTrackOverlap(db, userId, await daySpanMs(userId, trackSpan), null);
        return db.tripRoute.create({
          data: {
            userId,
            tripId: tripId ?? null,
            kind: "roadtrip",
            name: body.name,
            mode: body.mode,
            vehicle: body.vehicle ?? null,
            vehicleName: body.vehicleName ?? null,
            color: body.color,
            notes: body.notes,
            tags: body.tags ?? [],
            startOdometerKm: body.startOdometerKm,
            endOdometerKm: body.endOdometerKm,
            // Undefined: the trip's category decides (services/purpose/tripInheritance.ts).
            purpose: body.purpose,
            orderIdx: last ? last.orderIdx + 1 : 0,
            trackFromDay: trackSpan ? toDbDate(trackSpan.fromDay) : null,
            trackToDay: trackSpan ? toDbDate(trackSpan.toDay) : null,
          },
          include: ROUTE_SELECT,
        });
      };
      const route = await prisma.$transaction(write);
      await propagateWrite(prisma, userId, "roadtrip", route.id);
      logger.info({ operation: "roadtrip.create", routeId: route.id, tripId: tripId ?? null });
      res.status(201).json({ roadtrip: toDto(route) });
    } catch (error) {
      next(error);
    }
  }
);

/** GET /roadtrips/:id — the roadtrip, its stations with their stays, legs, day tours and costs. */
router.get(
  "/roadtrips/:id",
  authenticate,
  requireWriteScope,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.userId!;
      const id = await resolveRoadtrip(userId, req.params.id);

      const [route, stations, legs, tours, routing, expenseRows, base] = await Promise.all([
        prisma.tripRoute.findUniqueOrThrow({
          where: { id },
          include: { ...ROUTE_SELECT, trip: { select: { id: true, name: true } } },
        }),
        prisma.tripStop.findMany({
          where: { routeId: id },
          orderBy: { routeOrderIdx: "asc" },
          select: STATION_DTO_SELECT,
        }),
        prisma.tripRouteLeg.findMany({
          where: { routeId: id },
          orderBy: { fromStop: { routeOrderIdx: "asc" } },
        }),
        prisma.tripRoute.findMany({
          where: { userId, kind: "tour", anchorStop: { routeId: id } },
          select: {
            id: true,
            name: true,
            activity: true,
            anchorStopId: true,
            legs: { select: { distanceKm: true } },
            tracks: {
              select: {
                distanceKm: true,
                ascentM: true,
                movingSeconds: true,
                id: true,
                startedAt: true,
                timesKnown: true,
                source: true,
              },
              orderBy: { startedAt: "asc" },
            },
          },
        }),
        describeRoutingAvailability(userId),
        prisma.tripExpense.findMany({
          where: { userId, routeId: id },
          select: EXPENSE_SELECT,
          orderBy: EXPENSE_ORDER,
        }),
        getBaseCurrency(userId),
      ]);
      const expenses = expenseRows.map(toExpenseDto);

      const nights = nightsOf(stations);
      const resolver = await getCountryResolver();
      const span = spanOf(stations);
      const today = await todayFor(userId, req.header("x-client-zone") ?? null);
      const zones = await trackStartZones(
        tours.flatMap((t) => (t.tracks[0] ? [t.tracks[0].id] : []))
      );
      res.json({
        ...isoSpanDayFields(span.startDate, span.endDate, today),
        countries: stationCountries(stations, resolver),
        roadtrip: toDto(route),
        trip: route.trip,
        ...spanOf(stations),
        nights,
        stations: stations.map(toStationDto),
        legs: legs.map(toLegDto),
        tours: tours.map((t) => ({
          id: t.id,
          name: t.name,
          activity: t.activity,
          anchorStopId: t.anchorStopId,
          // A day tour is measured by its recording; legs only when it has none.
          distanceKm:
            t.tracks.length > 0
              ? t.tracks.reduce((sum, tr) => sum + tr.distanceKm, 0)
              : travelledKm(t.legs),
          ascentM: sumOverEvery(t.tracks.map((tr) => tr.ascentM)),
          movingSeconds: sumOverEvery(t.tracks.map((tr) => tr.movingSeconds)),
          startedAt: t.tracks[0]?.startedAt ?? null,
          times: workoutTimes(t.tracks[0] ?? null, zones),
          source: t.tracks[0]?.source ?? null,
        })),
        routingAvailable: routing.configured || routing.publicFallback === true,
        // The provider refuses requests right now (#411): the page says so instead of drawing chords silently.
        routingFailing: routing.failing,
        // Driven against planned, by the statistics' own timeline rule, and
        // what the kilometres were measured on (forgejo#179).
        progress: roadtripProgress(stations, legs, new Date()),
        // Money spent on the way (forgejo#140): the list, and its sums per
        // station, per station-to-station leg and in total — per currency.
        expenses,
        costs: roadtripCosts(stations, expenses, base),
      });
    } catch (error) {
      next(error);
    }
  }
);

router.use(stationRoutes);
router.use(photoRoutes);

export default router;
