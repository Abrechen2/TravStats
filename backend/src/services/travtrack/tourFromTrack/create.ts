import { prisma, type DbTransaction } from "../../../db";
import type { Prisma } from "../../../prisma";
import { AppError } from "../../../middleware/errorHandler";
import { localDay, toLocal } from "../../../shared/time/instant";
import { toDbDate } from "../../../shared/time/localDate";
import type { RoadtripVehicle } from "../../../shared/tour/roadtrip";
import { readRouteAndLegs } from "../../../routes/trips/tourRoutes";
import { replaceStationsIn, type Station } from "../../roadtrip/replaceStations";
import { propagateWrite, SHARE_TX_TIMEOUT_MS } from "../../sharing/propagate";
import { recordedLegKm, legDistanceKm } from "../../tour/tourDistance";
import { storeModeCorrection } from "../legs/setMode";
import type { LegMode } from "../legs/types";
import { roadtripPreviewFor } from "../roadtrip/load";
import type { PreviewStation, RoadtripPreview } from "../roadtrip/preview";
import { kindOfSpan } from "./suggest";

/**
 * `POST /travtrack/tour-from-track` (spec 2026-12-03-tour-from-track): the
 * span the user confirmed becomes ONE route, written in one transaction —
 *
 * - kind `tour` for a span inside one profile day, `roadtrip` for one across a
 *   night (owner default 2026-12-03);
 * - every station of the roadtrip preview (`roadtrip/preview.ts`, the same
 *   builder "Als Roadtrip übernehmen" uses) becomes a station of the route,
 *   with its recorded line as a `recorded` leg. A stop is a station, never a
 *   visit: nothing here writes a place visit (track-never-a-visit);
 * - the minute-exact span (`trackFromAt`/`trackUntilAt`), so a second tour of
 *   the same ride is refused (`TOUR_FROM_TRACK_OVERLAP`), as is one over a
 *   roadtrip already taken over for those days;
 * - the vehicle as the TravTrack mode of the span: ONE mode correction
 *   (`storeModeCorrection`), so the day view and the statistics read the ride
 *   as what it was. `other` names no mode and leaves the legs as derived.
 */

export type TourFromTrackInput = {
  fromMs: number;
  untilMs: number;
  name: string;
  vehicle: RoadtripVehicle;
  vehicleName?: string | null;
  /** Titles by preview station key; a station without one keeps its preview name, else "Halt N". */
  stationNames?: Record<string, string>;
};

const DAY_MS = 86_400_000;
const DEFAULT_STOP_LABEL = "Halt";

/** The TravTrack leg mode a vehicle is; null where it names none. */
export function legModeOfVehicle(vehicle: RoadtripVehicle): LegMode | null {
  switch (vehicle) {
    case "motorcycle":
      return "motorcycle";
    case "bicycle":
      return "cycle";
    case "car":
    case "motorhome":
    case "campervan":
    case "caravan":
      return "car";
    case "other":
      return null;
  }
}

/** The route's own leg mode (`tourDistance.LEG_MODES`). */
const routeModeOf = (vehicle: RoadtripVehicle) => (vehicle === "bicycle" ? "bike" : "road");

function minuteOfDay(ms: number, zone: string): number {
  const clock = toLocal(new Date(ms), zone).local;
  return Number(clock.slice(11, 13)) * 60 + Number(clock.slice(14, 16));
}

function stationsOf(
  preview: RoadtripPreview,
  zone: string,
  names: Record<string, string>
): Station[] {
  const day = (ms: number | null) => (ms === null ? null : toDbDate(localDay(new Date(ms), zone)));
  return preview.stations.map((s: PreviewStation, i) => ({
    title: (names[s.key]?.trim() || s.name?.trim() || `${DEFAULT_STOP_LABEL} ${i + 1}`).slice(
      0,
      200
    ),
    lat: s.lat,
    lon: s.lon,
    startDate: day(s.arriveMs ?? s.departMs),
    endDate: day(s.departMs ?? s.arriveMs),
    night: { kind: "pass", placeId: s.placeId },
  }));
}

/** A route already holding this ride: minute-exact, or by days for a takeover that has no minutes. */
async function overlapping(
  tx: DbTransaction,
  userId: string,
  span: { fromMs: number; untilMs: number },
  days: { first: string; last: string }
) {
  return tx.tripRoute.findFirst({
    where: {
      userId,
      OR: [
        {
          trackFromAt: { lt: new Date(span.untilMs) },
          trackUntilAt: { gt: new Date(span.fromMs) },
        },
        {
          trackFromAt: null,
          trackFromDay: { lte: toDbDate(days.last) },
          trackToDay: { gte: toDbDate(days.first) },
        },
      ],
    },
    select: { id: true, kind: true },
  });
}

export async function createTourFromTrack(userId: string, input: TourFromTrackInput) {
  const span = { fromMs: input.fromMs, untilMs: input.untilMs };
  if (span.untilMs <= span.fromMs) throw new AppError("untilMs must be after fromMs", 400);
  const preview = await roadtripPreviewFor(userId, span, (span.untilMs - span.fromMs) / DAY_MS);
  const zone = preview.zone;
  const kind = kindOfSpan(span, zone);
  const days = {
    first: localDay(new Date(span.fromMs), zone),
    last: localDay(new Date(span.untilMs - 1), zone),
  };
  const legMode = legModeOfVehicle(input.vehicle);
  const routeMode = routeModeOf(input.vehicle);

  const routeId = await prisma.$transaction(
    async (tx) => {
      // One writer per account at a time: two taps on "Anlegen" must not both pass the overlap check.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`tour-from-track:${userId}`}))`;
      const clash = await overlapping(tx, userId, span, days);
      if (clash) {
        throw new AppError(
          "A tour or roadtrip already holds this recorded span",
          409,
          "TOUR_FROM_TRACK_OVERLAP",
          undefined,
          { routeId: clash.id, kind: clash.kind }
        );
      }
      const last = await tx.tripRoute.findFirst({
        where: { userId, tripId: null },
        orderBy: { orderIdx: "desc" },
        select: { orderIdx: true },
      });
      // Propagated below, once the stations and legs are written (a new row has no copies yet).
      const route = await tx.tripRoute.create({
        data: {
          userId,
          tripId: null,
          kind,
          name: input.name.trim(),
          mode: routeMode,
          vehicle: input.vehicle,
          vehicleName: input.vehicleName ?? null,
          activity: kind === "tour" && input.vehicle === "bicycle" ? "bike" : null,
          tourDate: kind === "tour" ? toDbDate(days.first) : null,
          tourStartMinute: kind === "tour" ? minuteOfDay(span.fromMs, zone) : null,
          // A roadtrip also names its days, as a takeover does: the roadtrip page links back by them.
          trackFromDay: kind === "roadtrip" ? toDbDate(days.first) : null,
          trackToDay: kind === "roadtrip" ? toDbDate(days.last) : null,
          trackFromAt: new Date(span.fromMs),
          trackUntilAt: new Date(span.untilMs),
          orderIdx: last ? last.orderIdx + 1 : 0,
        },
        select: { id: true },
      });
      const { stations } = await replaceStationsIn(
        tx,
        userId,
        route.id,
        stationsOf(preview, zone, input.stationNames ?? {})
      );
      for (let i = 1; i < stations.length; i++) {
        const line = preview.legs[i - 1];
        const from = { lat: stations[i - 1].lat!, lon: stations[i - 1].lon! };
        const to = { lat: stations[i].lat!, lon: stations[i].lon! };
        const lineKm = legDistanceKm({
          source: "recorded",
          from,
          to,
          waypoints: line.coordinates,
        });
        // Propagated with the route below.
        await tx.tripRouteLeg.update({
          where: {
            routeId_fromStopId_toStopId: {
              routeId: route.id,
              fromStopId: stations[i - 1].id,
              toStopId: stations[i].id,
            },
          },
          data: {
            source: "recorded",
            mode: routeMode,
            confidence: "high",
            waypoints: line.coordinates as unknown as Prisma.InputJsonValue,
            distanceKm: recordedLegKm(lineKm, line.distanceKm),
          },
        });
      }
      if (legMode) await storeModeCorrection(tx, userId, span, legMode);
      await propagateWrite(tx, userId, "roadtrip", route.id);
      return route.id;
    },
    { timeout: SHARE_TX_TIMEOUT_MS }
  );
  const { route } = await readRouteAndLegs(routeId);
  return { route, kind, legMode, stationCount: preview.stations.length };
}
