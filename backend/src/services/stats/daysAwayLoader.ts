/**
 * Everything `daysAway` needs from the database, read once (forgejo#92).
 *
 * `computeDaysAway` is pure so the overlap arithmetic can be tested against
 * hand-written dates; this is the file that goes and gets the dates. It
 * decides two things and names both:
 *
 * 1. WHICH records count. Each domain's counting rule has one home and is
 *    applied here, never restated: `countableFlightWhere` for flights,
 *    `classifyStay` for stays, `classifyVisit` for visits, and for cruises the
 *    sailed predicate `/stats/cruise` and the passport already share
 *    (`status in flown, historical`). A `visited: false` house or place is a
 *    bookmark, not a visit — the same cut `shared/lodgingCounting.ts` and
 *    `shared/placeCounting.ts` make.
 * 2. WHICH rows to fetch for a window. A year-scoped summary reports the
 *    year's days, so a record is fetched when its span TOUCHES the window —
 *    a stay from 29 December to 3 January belongs to both years — and the
 *    pure function clips the days to the window. Fetching by "starts in the
 *    window" alone would lose the New Year stay from the second year.
 *
 * Only the date columns travel. A summary is read on every dashboard open,
 * and the whole point of a date-only projection is that a thousand stays cost
 * a thousand pairs of dates and nothing else.
 */

import type { Prisma } from "../../prisma";

import { prisma } from "../../db";
import { countableFlightWhere } from "../../shared/flightCounting";
import { classifyStay } from "../../shared/lodgingCounting";
import { stayNamesExactDays } from "../../shared/lodgingTiming";
import { classifyVisit } from "../../shared/placeCounting";
import { computeDaysAway, type DayWindow, type DaysAway } from "../../utils/stats/daysAway";
import { countableCruiseWhere } from "../../shared/cruiseCounting";
import { countableRailWhere, railDayKeys } from "../../shared/railCounting";
import { busDayKeys, countableBusWhere } from "../../shared/busCounting";
import { countableFerryWhere, ferryDayKeys } from "../../shared/ferryCounting";
import { loadVisibleDomainSet } from "../domainVisibility";
import { attestStation, roadtripHasStarted } from "./roadtripEvidence";

/** The sailed predicate — the cut `/stats/cruise` and the passport make. */

export interface DaysAwayScope {
  year?: number;
  fromDate?: string;
  toDate?: string;
}

/**
 * The window a summary scope describes, as inclusive ISO days — the same
 * semantics `buildWhere` gives a flight total: a year wins over a range, and a
 * range may be open at either end. An unparsable bound is dropped rather than
 * turned into an Invalid Date that Prisma would reject.
 */
export function daysAwayWindow(scope: DaysAwayScope): DayWindow | null {
  if (scope.year !== undefined) {
    return { from: `${scope.year}-01-01`, to: `${scope.year}-12-31` };
  }
  const day = (raw: string | undefined): string | undefined => {
    if (!raw) return undefined;
    const at = new Date(raw);
    return Number.isFinite(at.getTime()) ? at.toISOString().slice(0, 10) : undefined;
  };
  const from = day(scope.fromDate);
  const to = day(scope.toDate);
  return from === undefined && to === undefined ? null : { from, to };
}

const DAY_MS = 86_400_000;

/** The window's bounds as instants, for the queries. Exclusive upper bound. */
function windowInstants(window: DayWindow | null): { from: Date | null; to: Date | null } {
  return {
    from: window?.from ? new Date(`${window.from}T00:00:00Z`) : null,
    to: window?.to ? new Date(Date.parse(`${window.to}T00:00:00Z`) + DAY_MS) : null,
  };
}

/**
 * A span-shaped record touches the window when it starts before the window
 * ends and ends after the window starts. A missing end is read as the start,
 * which is what the pure function does with it too.
 */
function spanTouches<TStart extends string, TEnd extends string>(
  startCol: TStart,
  endCol: TEnd,
  window: DayWindow | null
): Record<string, unknown> {
  const { from, to } = windowInstants(window);
  const clauses: Record<string, unknown>[] = [];
  if (to !== null) {
    // Mirrors the lower bound below: a span with one end missing is placed by
    // the end it HAS. Testing the start column alone dropped a stay with a
    // known check-out and no check-in, because null fails `lt` — so the
    // unscoped summary counted its day and the same summary for its own year
    // counted none (AUD-084).
    clauses.push({
      OR: [{ [startCol]: { lt: to } }, { [startCol]: null, [endCol]: { lt: to } }],
    });
  }
  if (from !== null) {
    clauses.push({
      OR: [{ [endCol]: { gte: from } }, { [endCol]: null, [startCol]: { gte: from } }],
    });
  }
  return clauses.length > 0 ? { AND: clauses } : {};
}

function pointTouches(col: string, window: DayWindow | null): Record<string, unknown> {
  const { from, to } = windowInstants(window);
  if (from === null && to === null) return {};
  return {
    [col]: { ...(from !== null ? { gte: from } : {}), ...(to !== null ? { lt: to } : {}) },
  };
}

/** A ride's days sit on its stations' calendars, up to a day off UTC either way. */
function padWindow(window: DayWindow | null): DayWindow | null {
  if (window === null) return null;
  const shift = (day: string | undefined, by: number): string | undefined =>
    day === undefined
      ? undefined
      : new Date(Date.parse(`${day}T00:00:00Z`) + by * DAY_MS).toISOString().slice(0, 10);
  return { from: shift(window.from, -1), to: shift(window.to, 1) };
}

/**
 * Rail, bus and ferry rides share this shape (their where-inputs are identical
 * here). A ride always has a departure, so unlike `spanTouches` there is no
 * "start missing" branch (Prisma rejects a null filter on a required column);
 * a missing arrival is read as the departure.
 */
type RideWhere = Prisma.RailJourneyWhereInput &
  Prisma.BusJourneyWhereInput &
  Prisma.FerryJourneyWhereInput;

function rideTouches(window: DayWindow | null): RideWhere {
  const { from, to } = windowInstants(window);
  const clauses: RideWhere[] = [];
  if (to !== null) clauses.push({ departureTime: { lt: to } });
  if (from !== null) {
    clauses.push({
      OR: [{ arrivalTime: { gte: from } }, { arrivalTime: null, departureTime: { gte: from } }],
    });
  }
  return clauses.length > 0 ? { AND: clauses } : {};
}

export async function loadDaysAway(userId: string, scope: DaysAwayScope = {}): Promise<DaysAway> {
  const window = daysAwayWindow(scope);
  const now = new Date();
  // Rail counts only for a user who has the domain switched on — the same gate
  // the travel account and the cross-domain statistics pass.
  const visible = await loadVisibleDomainSet(userId);
  const railVisible = visible.has("rail");
  const busVisible = visible.has("bus");
  const ferryVisible = visible.has("ferry");
  const rideSelect = {
    departureTime: true,
    arrivalTime: true,
    depTimezone: true,
    arrTimezone: true,
  } as const;

  const [bus, ferry, rail, flights, cruises, stays, visits, roadtrips] = await Promise.all([
    busVisible
      ? prisma.busJourney.findMany({
          where: { userId, ...countableBusWhere(), ...rideTouches(padWindow(window)) },
          select: rideSelect,
        })
      : Promise.resolve([]),
    ferryVisible
      ? prisma.ferryJourney.findMany({
          where: { userId, ...countableFerryWhere(), ...rideTouches(padWindow(window)) },
          select: rideSelect,
        })
      : Promise.resolve([]),
    railVisible
      ? prisma.railJourney.findMany({
          where: {
            userId,
            ...countableRailWhere(),
            ...rideTouches(padWindow(window)),
          },
          select: { departureTime: true, arrivalTime: true, depTimezone: true, arrTimezone: true },
        })
      : Promise.resolve([]),
    prisma.flight.findMany({
      where: {
        userId,
        ...countableFlightWhere(),
        ...(spanTouches("departureTime", "arrivalTime", window) as Prisma.FlightWhereInput),
      },
      select: { departureTime: true, arrivalTime: true },
    }),
    prisma.cruise.findMany({
      where: {
        userId,
        ...countableCruiseWhere(),
        ...(spanTouches("startDate", "endDate", window) as Prisma.CruiseWhereInput),
      },
      select: { startDate: true, endDate: true },
    }),
    prisma.lodgingStay.findMany({
      where: {
        userId,
        lodging: { visited: true },
        ...(spanTouches("checkIn", "checkOut", window) as Prisma.LodgingStayWhereInput),
      },
      // `datePrecision` decides whether this stay can name days at all — a
      // MONTH placeholder spans a whole month while attesting a few nights.
      select: {
        checkIn: true,
        checkOut: true,
        stayZone: true,
        status: true,
        datePrecision: true,
        nights: true,
      },
    }),
    prisma.placeVisit.findMany({
      where: {
        userId,
        place: { visited: true },
        ...(pointTouches("visitedAt", window) as Prisma.PlaceVisitWhereInput),
      },
      select: { visitedAt: true },
    }),
    // Every roadtrip, unscoped: a station's days depend on the whole
    // roadtrip (has it started?) and on its night, neither of which a
    // column filter can answer. `computeDaysAway` clips to the window.
    prisma.tripRoute.findMany({
      where: { userId, kind: "roadtrip" },
      select: {
        stops: {
          where: { viaPoint: false },
          select: {
            startDate: true,
            endDate: true,
            overnight: true,
            lodgingStayId: true,
            lodgingStay: {
              select: {
                checkIn: true,
                checkOut: true,
                stayZone: true,
                datePrecision: true,
                nights: true,
                status: true,
              },
            },
          },
        },
      },
    }),
  ]);

  return computeDaysAway({
    flights: flights.map((f) => ({ from: f.departureTime, to: f.arrivalTime })),
    cruises: cruises.map((c) => ({ from: c.startDate, to: c.endDate })),
    // "Happened" is decided from the dates, not the cached status column —
    // see `classifyStay`. A stay still ahead, or one the user is sitting in,
    // is planned and contributes nothing yet.
    lodging: stays
      .filter((s) => classifyStay(s, now) === "visited")
      // A stay whose dates are a month or year placeholder attests nights but
      // names no days. Walking it invented 32 exact days of presence from a
      // three-night stay (AUD-083). Abstention is the result here: the days
      // are not known, and zero invented ones beats 32 wrong ones.
      .filter(stayNamesExactDays)
      .map((s) => ({ from: s.checkIn, to: s.checkOut })),
    places: visits
      .filter((v) => classifyVisit(v, now) === "visited")
      .map((v) => ({ at: v.visitedAt })),
    // A station of every state counts — driven through, a free pitch or a
    // booked bed, the traveller was away from home. A planned roadtrip and a
    // station still ahead count nothing, as the Stats overview rules.
    roadtrips: roadtrips
      .filter((route) => roadtripHasStarted(route.stops, now))
      .flatMap((route) => route.stops.flatMap((stop) => attestStation(stop, now) ?? [])),
    rail: rail.map((ride) => ({ days: railDayKeys(ride) })),
    bus: bus.map((ride) => ({ days: busDayKeys(ride) })),
    ferry: ferry.map((ride) => ({ days: ferryDayKeys(ride) })),
    window,
  });
}
