import { warnOlderEntriesOnDelete } from "../services/trip/warnOlderEntriesOnDelete";
import { Router, Response, NextFunction } from "express";
import { z } from "zod";
import { prisma } from "../db";
import { narrowShareSnapshots } from "../services/travtrack/shareNarrow";
import { lockTripPeriodAccounts, propagateTripPeriod } from "../services/sharing/tripPeriod";
import { authenticate, requireWriteScope, AuthRequest } from "../middleware/auth";
import { rejectDemo } from "../middleware/demoGuard";
import { AppError } from "../middleware/errorHandler";
import { linkDocuments, takeDocumentIds } from "../services/documents/documentService";
import { createTripSchema, updateTripSchema, assignFlightsSchema } from "../schemas/trip";
import { assertMergedTripDates } from "../services/trip/tripDateOrder";
import logger from "../utils/logger";
import { resolveCompanions, linkRowsFor } from "../services/companionService";
import { tripDayRules, tripTravelDays } from "../services/trips/travelDay";
import { statusFromOwnDates } from "../services/trips/ownDatesStatus";

import { detectTrips } from "../services/tripDetectionService";
import { recomputeTripStatus } from "../services/tripStatusService";
import { restatusIfDatesMoved } from "../services/trip/restatusAfterEdit";
import {
  findMicroTripCandidates,
  dissolveMicroTrips,
  mergeTrips,
} from "../services/tripCleanupService";
import {
  summariseTrip,
  checkOllamaAvailable,
  resolveOllamaTarget,
} from "../services/tripSummaryService";
import { emailParseLimiter } from "../middleware/rateLimit";
import { assertLlmCloudConsent, assertLlmEnabled } from "../services/llm/llmGate";
import { loadTripFigures } from "../services/trips/tripFigures";
import { tripListExtras } from "../services/trips/listExtras";
import { tripPageCost, tripsPageCosts } from "../services/trip/tripCostSuperlative";
import {
  TRIPS_LIST_INCLUDE,
  TRIPS_LIST_CAP,
  TRIP_BUS_SELECT,
  TRIP_RAIL_SELECT,
} from "../services/trip/tripsListInclude";
import { withRoadtripCounts } from "../services/trip/tripRoadtripCounts";
import { TRIP_DETAIL_RENTALS } from "../services/trip/tripsListInclude";
import {
  isPagedQuery,
  tripsListFacets,
  tripsListQuerySchema,
  tripsListWhere,
} from "../services/trip/tripsListQuery";
import {
  airportFactsFor,
  tripCountries,
  cruiseCountriesByTrip,
  lodgingCountriesByTrip,
  roadtripCountriesByTrip,
  placeCountriesByTrip,
  rideCountriesByTrip,
} from "./trips/tripCountries";
import { resolveTrip } from "./trips/resolveTrip";
import { refusesCoverImage } from "./trips/refusesCoverImage";
import { coverPatchData } from "../services/trip/tripCover";
import { toPhotoDto } from "./trips/photoDto";
import { NOT_A_COVER, TRIP_PHOTO_LIST_CAP } from "../services/trips/photoStation";
import { provenanceForWrite } from "../services/tripSummaryProvenance";
import { editedTripDays, typedTripDays } from "../services/timeModel/tripColumns";
import { enrichFlightsForClients } from "../services/flightAirportFacts";
import { withTripTimes } from "../services/trips/timesDto";
import { loadCo2Stats } from "../services/co2/co2Stats";
import { withTripDetailTimes } from "../services/trips/tripDetailTimes";
import { detachTrip } from "../services/sharing/detach";
import {
  propagateWrites,
  shareSnapshots,
  SHARE_TX_TIMEOUT_MS,
} from "../services/sharing/propagate";
import { newTripColor } from "../services/trip/newTripColor";
import { CRUISE_STOP_ORDER_BY } from "../shared/cruise/stopOrder";

// Re-exported for the Immich trip routers, which import it from here.
export { resolveTrip };

const router = Router();

export const reviewProposalSchema = z.object({
  flightIds: z.array(z.string().uuid()).min(2),
  name: z.string().trim().min(1).max(200),
  pnr: z.string().max(20).nullable().optional(),
  source: z.enum(["pnr", "home_loop", "continuity"]).optional(),
});

const detectTripsSchema = z.object({
  dryRun: z.boolean().optional().default(true),
  // Review-flow override: when provided in commit mode (dryRun=false),
  // commit only these proposals with their (possibly renamed) names.
  selectedProposals: z.array(reviewProposalSchema).optional(),
});

/**
 * POST /trips/detect — run heuristic auto-detection over the user's
 * trip-less flights. See `services/tripDetectionService.ts` for the
 * heuristic stack. Default `dryRun: true` returns proposals without
 * committing; set `dryRun: false` to atomically create trips and link
 * flights. Always cleans up orphan trips at the end of a non-dry run.
 */
router.post(
  "/trips/detect",
  authenticate,
  requireWriteScope,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.userId!;
      const { dryRun, selectedProposals } = detectTripsSchema.parse(req.body ?? {});
      const result = await detectTrips({ userId, dryRun, selectedProposals });
      logger.info({
        operation: "trips_detect",
        message: `Trip detection ${dryRun ? "dry-run" : "committed"}`,
        context: {
          userId,
          dryRun,
          proposed: result.proposed.length,
          created: result.created.length,
          orphansRemoved: result.orphansRemoved,
        },
      });
      res.json(result);
    } catch (error) {
      next(error);
    }
  }
);

/** GET /trips — list all trips for the current user */
router.get(
  "/trips",
  authenticate,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.userId!;
      // Opt-in: the costs below run their own UNCAPPED query (never the
      // `take`s here); the many other callers of this list never show them.
      const query = tripsListQuerySchema.parse(req.query);
      const { includeInsights } = query;
      const limit = query.limit ?? TRIPS_LIST_CAP;
      const offset = query.offset ?? 0;
      const where = await tripsListWhere(userId, query);
      const listed = await prisma.trip.findMany({
        where,
        // The page's display order (newest start first, undated last), so
        // "mehr laden" only appends. `startDay` is the stored local day the
        // card shows; a trip with no own dates is dated by its first flight on
        // the page, which is derived and cannot be pushed into the query, so
        // such trips sort as undated here. `id` breaks ties: neither column is
        // unique, so paging on them alone would skip or repeat rows.
        orderBy: [
          { startDay: { sort: "desc", nulls: "last" } },
          { startDate: { sort: "desc", nulls: "last" } },
          { id: "desc" },
        ],
        skip: offset,
        take: limit,
        include: TRIPS_LIST_INCLUDE,
      });
      // The cap is silent otherwise: a client could not tell 500 trips from
      // "the first 500 of 612". Only counted when the page came back full.
      const total =
        offset === 0 && listed.length < limit ? listed.length : await prisma.trip.count({ where });
      const facets = isPagedQuery(query) ? await tripsListFacets(userId, query.q) : undefined;
      const trips = await withRoadtripCounts(listed);
      // One batched airport lookup across EVERY trip's flights, not one per
      // trip: the cards need the same country derivation the detail page does,
      // and doing it per trip would turn one page load into N queries.
      // Cruise distance lives on the legs the sea router computed, one row per
      // port-to-port hop. One grouped query over every cruise on the page keeps
      // this at a constant query count, like the airport lookup above.
      const cruiseIds = trips.flatMap((t) => t.cruises.map((c) => c.id));
      const [
        facts,
        cruiseCountries,
        lodgingCountries,
        roadtripCountries,
        rideCountries,
        placeCountries,
        legSums,
      ] = await Promise.all([
        airportFactsFor(trips.flatMap((t) => t.flights)),
        cruiseCountriesByTrip(trips.map((t) => t.id)),
        lodgingCountriesByTrip(trips.map((t) => t.id)),
        roadtripCountriesByTrip(trips.map((t) => t.id)),
        rideCountriesByTrip(trips.map((t) => t.id)),
        placeCountriesByTrip(trips.map((t) => t.id)),
        cruiseIds.length > 0
          ? prisma.cruiseLeg.groupBy({
              by: ["cruiseId"],
              where: { cruiseId: { in: cruiseIds } },
              _sum: { distanceKm: true },
            })
          : Promise.resolve([]),
      ]);
      const distanceByCruise = new Map(
        legSums.map((row) => [row.cruiseId, row._sum.distanceKm ?? 0])
      );
      // Every card's cost and the superlative: one load, one rule (forgejo#274).
      const insights = includeInsights ? await tripsPageCosts(userId) : undefined;
      const travelDays = await tripTravelDays(userId, trips, req.header("x-client-zone") ?? null);
      const extras = await tripListExtras(userId, trips, req.header("x-client-zone") ?? null);
      res.json({
        today: extras.today,
        trips: trips.map((t) => ({
          ...withTripTimes(t),
          travelDay: travelDays.get(t.id) ?? null,
          ...extras.fields(t),
          // `flights` is capped per trip (TRIPS_LIST_INCLUDE); say so, so the
          // card does not present a partial list as the whole trip.
          flightsTruncated: t._count.flights > t.flights.length,
          cruises: t.cruises.map((c) => ({
            ...c,
            distanceKm: Math.round(distanceByCruise.get(c.id) ?? 0),
          })),
          countries: tripCountries(
            t.countries,
            t.flights,
            facts,
            cruiseCountries.get(t.id) ?? [],
            lodgingCountries.get(t.id) ?? [],
            roadtripCountries.get(t.id) ?? [],
            rideCountries.get(t.id) ?? [],
            placeCountries.get(t.id) ?? []
          ),
          ...(insights && { cost: insights.tripCosts[t.id] }),
        })),
        total,
        truncated: total > offset + listed.length,
        ...(facets && { facets }),
        ...(insights && { mostExpensiveTrip: insights.mostExpensiveTrip }),
      });
    } catch (error) {
      next(error);
    }
  }
);

const dissolveTripsSchema = z.object({
  tripIds: z.array(z.string().uuid()).min(1).max(500),
});

export const mergeTripsSchema = z.object({
  tripIds: z.array(z.string().uuid()).min(2).max(100),
  name: z.string().trim().min(1).max(200).optional(),
  targetId: z.string().uuid().optional(),
});

/**
 * GET /trips/cleanup/micro — list "micro-trip" candidates: trips that
 * wrap at most 2 flights and carry no other content (no cruises, stops,
 * journal entries, photos, notes). These are typically legacy artifacts
 * of the old per-booking auto-detection. Registered before /trips/:id
 * so "cleanup" is not consumed as an id.
 */
router.get(
  "/trips/cleanup/micro",
  authenticate,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const candidates = await findMicroTripCandidates(req.userId!);
      res.json({ candidates });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /trips/cleanup/dissolve — delete the given micro-trips. Flights
 * and bookings survive (FK onDelete: SetNull); ids are re-validated
 * against the candidate criteria server-side.
 */
router.post(
  "/trips/cleanup/dissolve",
  authenticate,
  requireWriteScope,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const { tripIds } = dissolveTripsSchema.parse(req.body);
      const result = await dissolveMicroTrips(req.userId!, tripIds);
      res.json(result);
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /trips/merge — merge several trips into one journey. All linked
 * entities move to the target trip; metadata arrays are unioned; source
 * trips are deleted.
 */
router.post(
  "/trips/merge",
  authenticate,
  requireWriteScope,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = mergeTripsSchema.parse(req.body);
      const result = await mergeTrips(req.userId!, body);
      res.json(result);
    } catch (error) {
      next(error);
    }
  }
);

/** GET /trips/:id */
router.get(
  "/trips/:id",
  authenticate,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.userId!;
      const trip = await prisma.trip.findFirst({
        where: { id: req.params.id, userId },
        include: {
          bookings: true,
          flights: { orderBy: { departureTime: "asc" } },
          cruises: {
            include: {
              ship: true,
              departurePort: true,
              arrivalPort: true,
              stops: { include: { port: true }, orderBy: CRUISE_STOP_ORDER_BY },
            },
            orderBy: { startDate: "asc" },
          },
          stops: { orderBy: [{ orderIdx: "asc" }, { startDate: "asc" }] },
          journalEntries: {
            orderBy: { date: "asc" },
            include: { photos: { orderBy: { sortIdx: "asc" }, include: { tripPhoto: true } } },
          },
          // Capped like GET /trips/:id/photos: an album of 5k photos was 5k rows
          // on every trip open. `photoCount` carries the true total (forgejo#381).
          photos: {
            where: NOT_A_COVER,
            orderBy: [{ sortIdx: "asc" }, { createdAt: "asc" }],
            take: TRIP_PHOTO_LIST_CAP,
          },
          _count: { select: { photos: { where: NOT_A_COVER } } },
          immichAlbums: { orderBy: { sortIdx: "asc" } },
          // A LodgingStay linked to this trip (StayEditor's tripId picker) —
          // the spec requires it to surface as check-in/check-out entries on
          // the trip timeline (frontend/src/pages/TripDetailPage.tsx), which
          // needs the lodging's name, so `lodging` is always included here.
          lodgingStays: { include: { lodging: true }, orderBy: { checkIn: "asc" } },
          // Train rides for the timeline, logistics and the map (stations + stored line).
          railJourneys: { select: TRIP_RAIL_SELECT, orderBy: { departureTime: "asc" } },
          // Bus rides for the timeline and the map, between the hotels (forgejo#180).
          busJourneys: { select: TRIP_BUS_SELECT, orderBy: { departureTime: "asc" } },
          ferryJourneys: { orderBy: { departureTime: "asc" } },
          rentalBookings: TRIP_DETAIL_RENTALS,
        },
      });
      if (!trip) throw new AppError("Trip not found", 404);
      // Map raw photo rows to DTOs (drops internal "__cover__" sentinel
      // photos so the gallery never shows the cover twice).
      const photos = trip.photos.filter((p) => p.caption !== "__cover__").map(toPhotoDto);
      const { _count: counts, ...tripRow } = trip;
      const photoCount = counts.photos;
      // One airport lookup serves two gaps the beta UAT found: the timeline
      // rendered each end in the VIEWER's clock (a JFK arrival read six hours
      // off), and the countries tile stayed at 0 because `trips.countries` is a
      // stored column nobody derives and `overflownCountries` is empty for
      // manually created flights.
      // `cost`: the server's figure (forgejo#274), the page sums nothing itself.
      const [
        facts,
        cruiseCountries,
        lodgingCountries,
        roadtripCountries,
        rideCountries,
        placeCountries,
        cost,
        distance,
        co2,
      ] = await Promise.all([
        airportFactsFor(trip.flights),
        cruiseCountriesByTrip([trip.id]),
        lodgingCountriesByTrip([trip.id]),
        roadtripCountriesByTrip([trip.id]),
        rideCountriesByTrip([trip.id]),
        placeCountriesByTrip([trip.id]),
        tripPageCost(userId, trip.id),
        loadTripFigures(userId, trip.id),
        // The trip's carbon per mode, each listed (forgejo#395).
        loadCo2Stats(userId, trip.id),
      ]);
      // The stored zone first, then the catalogue — with `times` (ADR 0002).
      const flights = await enrichFlightsForClients(trip.flights);
      const countries = tripCountries(
        trip.countries,
        trip.flights,
        facts,
        cruiseCountries.get(trip.id) ?? [],
        lodgingCountries.get(trip.id) ?? [],
        roadtripCountries.get(trip.id) ?? [],
        rideCountries.get(trip.id) ?? [],
        placeCountries.get(trip.id) ?? []
      );
      // Each entry carries the photos it shows, in the gallery's own shape.
      const journalEntries = trip.journalEntries.map(({ photos: links, ...entry }) => ({
        ...entry,
        photos: links.map((link) => toPhotoDto(link.tripPhoto)),
      }));
      const travelDays = await tripTravelDays(userId, [trip], req.header("x-client-zone") ?? null);
      const dayRules = await tripDayRules(userId, [trip]);
      res.json({
        trip: withTripDetailTimes({
          ...tripRow,
          travelDay: travelDays.get(trip.id) ?? null,
          dayRule: dayRules.get(trip.id),
          photos,
          photoCount,
          photosTruncated: photoCount > photos.length,
          flights,
          countries,
          journalEntries,
          cost,
          co2,
          ...distance,
        }),
      });
    } catch (error) {
      next(error);
    }
  }
);

/** POST /trips */
router.post(
  "/trips",
  authenticate,
  requireWriteScope,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.userId!;
      const body = createTripSchema.parse(req.body);
      if (await refusesCoverImage(userId, body.coverImageUrl, res)) return;
      const documentIds = await takeDocumentIds(userId, req.body);

      const color = body.color ?? (await newTripColor(userId));

      // Resolve companion names to Companion entities up front (find-or-create
      // is idempotent via companionService, so it's safe to run outside the
      // transaction below). The trip row and its links are written together
      // inside a transaction so a failure never leaves the legacy `companions`
      // array and the `companionLinks` table disagreeing.
      const companionNames = body.companions ?? [];
      const resolvedCompanions = await resolveCompanions(userId, companionNames);

      const trip = await prisma.$transaction(async (tx) => {
        const created = await tx.trip.create({
          data: {
            userId,
            name: body.name,
            description: body.description,
            color,
            startDate: body.startDate,
            endDate: body.endDate,
            ...typedTripDays(body),
            // Status derivation (spec 2026-07-17-status-from-dates) normally
            // reads linked flights/cruises, which cannot exist yet — a trip must
            // exist before anything can reference its id. Falling through to the
            // column default meant every hand-made trip was born "completed",
            // including one starting next week; the dates the user had just
            // typed were never consulted. So when no segments exist, derive from
            // the trip's OWN bounds. recomputeTripStatus() still takes over the
            // moment segments get linked (assign-flights, bookings link, PNR
            // auto-trip creation, trip detection).
            status:
              body.status ??
              (await statusFromOwnDates(userId, body.startDate, body.endDate)) ??
              undefined,
            category: body.category,
            tags: body.tags,
            // Dual write: resolved display names keep this legacy array in
            // agreement with `companionLinks` below (trimmed, blanks dropped,
            // newest spelling wins) — the previous image still reads this column.
            companions: resolvedCompanions.map((c) => c.displayName),
            notes: body.notes,
            summary: body.summary,
            ...provenanceForWrite(body.summary, null),
            originLabel: body.originLabel,
            destinationLabel: body.destinationLabel,
            coverImageUrl: body.coverImageUrl,
            // A crop without a cover has nothing to frame.
            coverCrop: body.coverImageUrl ? body.coverCrop : undefined,
            coverSource: body.coverImageUrl ? "manual" : undefined,
            icon: body.icon,
            countries: body.countries,
          },
        });

        if (resolvedCompanions.length > 0) {
          await tx.tripCompanion.createMany({
            data: linkRowsFor(resolvedCompanions.map((c) => c.id)).map((row) => ({
              ...row,
              tripId: created.id,
            })),
            skipDuplicates: true,
          });
        }

        return created;
      });
      await linkDocuments(userId, documentIds, { type: "trip", id: trip.id });

      logger.info({ tripId: trip.id, userId }, "[Trips] Created trip");
      res.status(201).json({ trip: withTripTimes(trip) });
    } catch (error) {
      next(error);
    }
  }
);

/** PATCH /trips/:id */
router.patch(
  "/trips/:id",
  authenticate,
  requireWriteScope,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.userId!;
      const existing = await prisma.trip.findFirst({
        where: { id: req.params.id, userId },
      });
      if (!existing) throw new AppError("Trip not found", 404);

      const body = updateTripSchema.parse(req.body);
      if (await refusesCoverImage(userId, body.coverImageUrl, res)) return;

      // Judged on what the PATCH leaves behind — moving only the end date
      // before the stored start would otherwise answer 200 and store a trip
      // that ends before it begins (SRV-TRIP-DATE-001).
      assertMergedTripDates(body, existing);
      const days = editedTripDays(body, existing);

      // Status derivation (spec 2026-07-17-status-from-dates): the schema
      // still ACCEPTS `status` for API compat (never a 400), but the route
      // ignores it — a stale client's guess must not fight the derivation.
      if (body.status !== undefined) {
        logger.debug({ operation: "trip_status_field_ignored", tripId: req.params.id });
      }

      // Replace rather than append — an update always carries the FULL
      // companion list for the trip, so stale links must go. Resolution
      // itself (find-or-create against Companion) is idempotent and safe to
      // run here, outside any transaction — same reasoning as the create
      // handler. The actual link replacement is deferred and run together
      // with the `trip.update` call below inside one `prisma.$transaction`,
      // so a failure between the two never leaves the legacy array and
      // `companionLinks` disagreeing (undefined here means "untouched": the
      // companions field was not part of this update at all).
      let resolvedCompanionsForUpdate: { id: string; displayName: string }[] | undefined;
      if (body.companions !== undefined) {
        resolvedCompanionsForUpdate = await resolveCompanions(userId, body.companions);
      }

      const daysChanged = Object.keys(days).length > 0;
      const trip = await prisma.$transaction(
        async (tx) => {
          // A shared route narrows to the trip's new days in this transaction,
          // never widens (TravTrack plan T7): the former days are recorded by a
          // trigger on the row, and a failed narrowing fails the edit.
          if (daysChanged) await lockTripPeriodAccounts(tx, userId, existing.id);
          if (resolvedCompanionsForUpdate !== undefined) {
            await tx.tripCompanion.deleteMany({ where: { tripId: existing.id } });
            if (resolvedCompanionsForUpdate.length > 0) {
              await tx.tripCompanion.createMany({
                data: linkRowsFor(resolvedCompanionsForUpdate.map((c) => c.id)).map((row) => ({
                  ...row,
                  tripId: existing.id,
                })),
                skipDuplicates: true,
              });
            }
          }

          const updated = await tx.trip.update({
            where: { id: req.params.id },
            data: {
              ...(body.name !== undefined && { name: body.name }),
              ...(body.description !== undefined && {
                description: body.description,
              }),
              ...(body.color !== undefined && { color: body.color }),
              ...days,
              ...(body.category !== undefined && { category: body.category }),
              ...(body.tags !== undefined && { tags: body.tags }),
              ...(resolvedCompanionsForUpdate !== undefined && {
                companions: resolvedCompanionsForUpdate.map((c) => c.displayName),
              }),
              ...(body.notes !== undefined && { notes: body.notes }),
              ...(body.summary !== undefined && { summary: body.summary }),
              ...provenanceForWrite(body.summary, existing.summary),
              ...(body.originLabel !== undefined && {
                originLabel: body.originLabel,
              }),
              ...(body.destinationLabel !== undefined && {
                destinationLabel: body.destinationLabel,
              }),
              ...coverPatchData(body, existing),
              ...(body.icon !== undefined && { icon: body.icon }),
              ...(body.countries !== undefined && { countries: body.countries }),
            },
          });
          if (daysChanged) {
            await narrowShareSnapshots(tx, userId, { tripId: updated.id });
            // The period is a fact of a shared trip; the name is not (forgejo#280 point 4).
            await propagateTripPeriod(tx, userId, updated.id, existing);
          }
          return updated;
        },
        { timeout: 60_000 }
      );

      // Moving a trip's own dates moves its status, and this handler never
      // recomputed at all (AUD-024). After the transaction, like every other
      // caller: the derivation reads the row it is about to judge.
      const shown = withTripTimes(await restatusIfDatesMoved(trip, days));
      res.json({ trip: shown });
    } catch (error) {
      next(error);
    }
  }
);

/** DELETE /trips/:id */
router.delete(
  "/trips/:id",
  authenticate,
  requireWriteScope,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.userId!;
      const existing = await prisma.trip.findFirst({
        where: { id: req.params.id, userId },
      });
      if (!existing) throw new AppError("Trip not found", 404);

      // A roadtrip and a tour are domains of their own and outlive the trip, as a
      // flight or a cruise does (tours since tours-own-domain T1); the schema's
      // cascade is right for mere scaffolding and wrong for them. A stop
      // borrowed from the timeline becomes the route's own first — it would go
      // with the trip. A tour drawn over the trip's timeline used to cascade
      // away with its geometry and legs; now it ends detached.
      await prisma.$transaction(async (tx) => {
        // A shared trip leaves its group first — before its routes leave the trip, or their
        // keys would outlive the group: the others keep their copies and are told (design
        // 2026-10-09, decision 5).
        await detachTrip(tx, userId, existing);
        for (const kind of ["roadtrip", "tour"] as const) {
          const routes = await tx.tripRoute.findMany({
            where: { tripId: existing.id, kind },
            select: { id: true },
          });
          const ids = routes.map((r) => r.id);
          if (ids.length === 0) continue;
          // share-exempt: detachTrip above already cleared the keys and told the members
          await tx.tripStop.updateMany({
            where: { routeId: { in: ids }, tripId: existing.id },
            data: { tripId: null, domain: kind },
          });
          // share-exempt: detachTrip above already cleared the keys and told the members
          await tx.tripRoute.updateMany({ where: { id: { in: ids } }, data: { tripId: null } });
        }
        await warnOlderEntriesOnDelete(tx, existing);
        await tx.trip.delete({ where: { id: existing.id } });
      });
      logger.info({ tripId: req.params.id, userId }, "[Trips] Deleted trip");
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  }
);

/** POST /trips/:id/flights — assign/unassign flights */
router.post(
  "/trips/:id/flights",
  authenticate,
  requireWriteScope,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.userId!;
      const trip = await prisma.trip.findFirst({
        where: { id: req.params.id, userId },
      });
      if (!trip) throw new AppError("Trip not found", 404);

      const { flightIds, action } = assignFlightsSchema.parse(req.body);

      const flights = await prisma.flight.findMany({
        where: { id: { in: flightIds }, userId },
        select: { id: true },
      });
      if (flights.length !== flightIds.length) {
        throw new AppError("One or more flights not found", 404);
      }

      await prisma.$transaction(
        async (tx) => {
          const before = await shareSnapshots(tx, "flight", flightIds);
          if (action === "add") {
            await tx.flight.updateMany({
              where: { id: { in: flightIds }, userId },
              data: { tripId: trip.id },
            });
          } else {
            await tx.flight.updateMany({
              where: { id: { in: flightIds }, userId, tripId: trip.id },
              data: { tripId: null },
            });
          }
          // Into a shared trip: copied to the others; out of one: they are told.
          await propagateWrites(tx, userId, "flight", flightIds, before);
        },
        { timeout: SHARE_TX_TIMEOUT_MS }
      );
      await recomputeTripStatus(trip.id);

      res.json({
        message: `Flights ${action === "add" ? "added to" : "removed from"} trip`,
      });
    } catch (error) {
      next(error);
    }
  }
);

/* ─────────── LLM summary (iter 9) ─────────── */

/**
 * The reader's language travels with the request: the server keeps no
 * per-user language (the frontend detects it and stores it client-side), and
 * a German instance with an English reader must not get a German summary.
 * Absent means German, the app's primary language.
 */
const summarizeBodySchema = z.object({
  language: z.enum(["de", "en"]).optional(),
});

/**
 * POST /trips/:id/summarize — generate + persist a 3-paragraph summary
 *
 * Refused for the SHARED demo account, for the same reason the Immich and
 * Dawarich resolvers hand it nothing (independent review 2026-09-17, A2): the
 * target below is the OPERATOR's Ollama, lent to every account on the
 * instance. That is a fair loan to the people they invited, and an open
 * compute endpoint for the `demo` login whose password is printed on a public
 * login page. The frontend stops offering the card for that account, so this
 * is the door behind the hidden button, not the user-facing refusal.
 */
router.post(
  "/trips/:id/summarize",
  authenticate,
  rejectDemo,
  requireWriteScope,
  emailParseLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.userId!;
      await resolveTrip(userId, req.params.id);

      const parsed = summarizeBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) throw new AppError(parsed.error.message, 400);
      const language = parsed.data.language ?? "de";

      // Switched off by the admin: refused as LLM_DISABLED before any probe,
      // so the client can tell "turned off" from "unreachable" below.
      await assertLlmEnabled();
      // The admin's provider (parser settings), then the environment — the
      // same resolution the parsers use, so one configured model serves both.
      const target = await resolveOllamaTarget(userId);
      // A cloud provider without the admin's consent is refused before the
      // probe, with its own code — the brief is personal travel data.
      await assertLlmCloudConsent(target, { userId });
      const ollamaUp = await checkOllamaAvailable(target);
      if (!ollamaUp) {
        throw new AppError(
          "LLM service unavailable. Configure the AI provider under Admin → Parser and ensure the model is available.",
          503
        );
      }

      const result = await summariseTrip(req.params.id, userId, { language, target });
      res.json(result);
    } catch (error) {
      next(error);
    }
  }
);

export default router;
