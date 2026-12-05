import { prisma } from "../db";
import type { Prisma } from "../prisma";
import { isValidZone } from "../shared/time/zonedParts";
import logger from "../utils/logger";
import {
  FLIGHT_ARRIVAL_SLACK_HOURS,
  FLIGHT_DEPARTURE_SLACK_HOURS,
  FLIGHT_TRACKED_ARRIVAL_WINDOW_HOURS,
  CRUISE_PASSTHROUGH,
  CRUISE_COMPLETED,
  CRUISE_LEGACY_COMPLETED,
  dayBeginsAt,
  deriveBusStatus,
  deriveCruiseStatus,
  deriveRailStatus,
  deriveRentalStatus,
  deriveTripStatus,
  tripStatusBounds,
} from "../shared/statusDerivation";
import { dayAnchorNow, now as clockNow } from "../shared/time/clock";
import { HOME_ZONE_SINCE_EVER } from "./settings/homeZoneSpans";
import type { HomeSpan } from "../shared/time/travelDay";
import { profileZoneFromSettings } from "../shared/time/profileZone";
import {
  CLOCKLESS_PRECISIONS,
  RAIL_CLOCK_SELECT,
  departureClockedWhere,
  rideEndsAt,
  rideStatusSpan,
} from "../shared/railClock";
import { CRUISE_ZONE_SELECT, cruiseEndZones } from "./trips/statusZones";
import { withChangeSource } from "./changeLedger/context";

const H = 60 * 60 * 1000;

/** Which users a day-column sweep covers: listed ones, or everyone not listed. */
type UserScope = { userId: { in: string[] } } | { userId: { notIn: string[] } };

/**
 * Users grouped by the zone that answers "today" for them (ADR 0002 D4): one
 * group per profile zone, and one UTC group for everyone else — accounts with
 * no usable zone, which `profileZoneOf` also answers in UTC.
 */
/**
 * Every user's profile zone. A user without one is absent and reads "today"
 * in UTC — the documented default (`profileZone.ts`), never a place's zone.
 */
async function profileZonesByUser(): Promise<Map<string, string>> {
  const rows = await prisma.userSettings.findMany({ select: { userId: true, data: true } });
  return new Map(rows.map((row) => [row.userId, profileZoneFromSettings(row.data).zone]));
}

/** Every account's dated home zones, ascending — the fallback zone of a day anchor (ADR 0004 §6). */
async function homeSpansByUser(): Promise<Map<string, HomeSpan[]>> {
  const rows = await prisma.homeZoneSpan.findMany({
    orderBy: [{ userId: "asc" }, { fromAt: "asc" }],
    select: { userId: true, fromAt: true, zone: true },
  });
  const byUser = new Map<string, HomeSpan[]>();
  for (const row of rows) {
    const span = {
      fromAt:
        row.fromAt.getTime() <= HOME_ZONE_SINCE_EVER.getTime() ? null : row.fromAt.toISOString(),
      zone: row.zone,
    };
    byUser.set(row.userId, [...(byUser.get(row.userId) ?? []), span]);
  }
  return byUser;
}

async function profileZoneScopes(): Promise<Array<{ zone: string; scope: UserScope }>> {
  const rows = await prisma.userSettings.findMany({ select: { userId: true, data: true } });
  const byZone = new Map<string, string[]>();
  for (const row of rows) {
    const { zone, source } = profileZoneFromSettings(row.data);
    if (source !== "profile" || zone === "UTC") continue;
    byZone.set(zone, [...(byZone.get(zone) ?? []), row.userId]);
  }
  const listed = [...byZone.values()].flat();
  return [
    ...[...byZone.entries()].map(([zone, ids]) => ({ zone, scope: { userId: { in: ids } } })),
    { zone: "UTC", scope: { userId: { notIn: listed } } },
  ];
}

/**
 * Cruises: derived row by row from the days their first and last port begin in — the same
 * instants `tripStatusBounds` reads — so a trip's status and its cruise's never disagree. An end
 * whose port names no zone begins on the owner's home clock in force that day (dated spans).
 */
async function sweepCruises(
  now: Date,
  zoneOfUser: Map<string, string>,
  spansOfUser: Map<string, HomeSpan[]>
): Promise<number> {
  const cruises = await prisma.cruise.findMany({
    where: { status: { notIn: [...CRUISE_PASSTHROUGH] } },
    select: {
      id: true,
      userId: true,
      status: true,
      startDate: true,
      endDate: true,
      ...CRUISE_ZONE_SELECT,
    },
  });
  let changed = 0;
  for (const cruise of cruises) {
    const home = zoneOfUser.get(cruise.userId) ?? "UTC";
    const spans = spansOfUser.get(cruise.userId);
    const ends = cruiseEndZones(cruise.stops);
    const derived = deriveCruiseStatus({
      startDate: dayBeginsAt(cruise.startDate, ends.startZone, spans, home),
      endDate: dayBeginsAt(cruise.endDate, ends.endZone, spans, home),
      current: cruise.status,
      now,
    });
    if (derived !== cruise.status) {
      await prisma.cruise.update({ where: { id: cruise.id }, data: { status: derived } });
      changed++;
    }
  }
  return changed;
}

/**
 * Cruises and stays are dated by DAY columns (UTC-midnight anchors), so their
 * "has it begun / is it over" is asked against the user's profile-zone wall
 * clock (`dayAnchorNow`), not the Greenwich instant: a stay in a Kiritimati
 * account completes when check-out day begins there, fourteen hours before
 * it begins in UTC.
 */
async function sweepDayStatuses(scope: UserScope): Promise<{ cruises: number }> {
  /**
   * Hourly convergence sweep (spec 2026-07-17-status-from-dates): makes the
   * stored temporal statuses agree with the dates. Generalizes and replaces
   * the retired one-way flips (transitionZombieFlights, transitionPastCruises).
   * Passthrough statuses (cancelled/historical/duplicated) are never touched.
   *
   * Hysteresis in the slack band: The flown→scheduled revert covers only
   * STRICTLY FUTURE dates (arrival/departure > now), intentionally leaving
   * the FLIGHT_ARRIVAL_SLACK_HOURS band (now-1h to now) untouched. This band
   * is a hysteresis zone: a stored "flown" status is legitimate there
   * (from user/parser-set values at creation/import, direct script/seed writes,
   * or pre-existing data—the pending-update apply path never touches status,
   * and the only automated status writers are the legacy one-way flips this sweep
   * replaces, retired in a follow-up task, whose 6h/30h/48h cutoffs equal these
   * slack constants), and reverting it would fight deliberate data on every hourly
   * sweep. The deriver's "scheduled" return for the whole band applies to WRITE
   * paths; the sweep deliberately does NOT narrow its window to match—only
   * corrects clearly contradictory (future-dated) rows.
   */
  // Cruises: the retired `flown` spelling first (#357) — a row a stale writer
  // slipped in converges to `completed` before the date rules below read it.
  const cruiseLegacy = await prisma.cruise.updateMany({
    where: { ...scope, status: CRUISE_LEGACY_COMPLETED },
    data: { status: CRUISE_COMPLETED },
  });
  // The date rules of a cruise live in `sweepCruises`: each end on its own port's clock.

  return { cruises: cruiseLegacy.count };
}

/**
 * Stays swept against ONE zone's wall clock: the home zone for a stay that names no zone of its
 * own, the stay's `stayZone` for the rest (ADR 0004 §6, rule 5 — each entry in its own zone).
 */
async function sweepStays(
  anchor: Date,
  where: Prisma.LodgingStayWhereInput,
  /** A stay surely begun/over at `lo` and surely not begun/over at `hi`; one zone: both = anchor. */
  bounds: { lo: Date; hi: Date } = { lo: anchor, hi: anchor }
): Promise<number> {
  // Lodging stays: the same three-way split as cruises, but with NO slack —
  // a check-out is a calendar fact the user typed, not a revisable estimate,
  // and no legacy one-way flip ever wrote this column, so there is no
  // deliberate data for a hysteresis band to protect. Both dates are NOT NULL
  // on this table, which is why these queries need no null branches.
  const lodgingToInProgress = await prisma.lodgingStay.updateMany({
    where: {
      ...where,
      status: { in: ["scheduled", "completed"] },
      checkIn: { lte: bounds.lo },
      checkOut: { gt: bounds.hi },
    },
    data: { status: "in_progress" },
  });
  const lodgingToCompleted = await prisma.lodgingStay.updateMany({
    where: {
      ...where,
      status: { in: ["scheduled", "in_progress"] },
      checkOut: { lte: bounds.lo },
    },
    data: { status: "completed" },
  });
  const lodgingToScheduled = await prisma.lodgingStay.updateMany({
    where: {
      ...where,
      status: { in: ["in_progress", "completed"] },
      checkIn: { gt: bounds.hi },
    },
    data: { status: "scheduled" },
  });
  return lodgingToInProgress.count + lodgingToCompleted.count + lodgingToScheduled.count;
}

/**
 * A day begins anywhere between 12 h before and 14 h after its UTC midnight, so a stay dated two
 * days or more from now is settled whatever zone its day is read in.
 */
const HOME_STAY_SETTLED_MS = 48 * 3_600_000;

/**
 * Stays that name no zone: each day begins on the home clock IN FORCE THEN (`home_zone_spans`,
 * ADR 0004 §6 rule 5) — never the zone the profile names today, which would move an old stay's
 * status after a profile change. Settled stays go through SQL; only the ones within two days of
 * now are read per row.
 */
async function sweepHomeZoneStays(
  now: Date,
  where: Prisma.LodgingStayWhereInput,
  zoneOfUser: Map<string, string>,
  spansOfUser: Map<string, HomeSpan[]>
): Promise<number> {
  const lo = new Date(now.getTime() - HOME_STAY_SETTLED_MS);
  const hi = new Date(now.getTime() + HOME_STAY_SETTLED_MS);
  let changed = await sweepStays(lo, where, { lo, hi });
  const near = await prisma.lodgingStay.findMany({
    where: {
      // AND, not a spread: `where` carries its own OR (no zone of its own), which a second
      // OR key would overwrite and pull zoned stays into the home-clock pass.
      AND: [
        where,
        { status: { in: ["scheduled", "in_progress", "completed"] } },
        { OR: [{ checkIn: { gt: lo, lte: hi } }, { checkOut: { gt: lo, lte: hi } }] },
      ],
    },
    select: { id: true, userId: true, status: true, checkIn: true, checkOut: true },
  });
  const ids: Record<"scheduled" | "in_progress" | "completed", string[]> = {
    scheduled: [],
    in_progress: [],
    completed: [],
  };
  for (const stay of near) {
    const home = zoneOfUser.get(stay.userId) ?? "UTC";
    const spans = spansOfUser.get(stay.userId);
    const began = dayBeginsAt(stay.checkIn, null, spans, home);
    const over = dayBeginsAt(stay.checkOut, null, spans, home);
    const status =
      over && over <= now ? "completed" : began && began <= now ? "in_progress" : "scheduled";
    if (status !== stay.status) ids[status].push(stay.id);
  }
  for (const status of ["scheduled", "in_progress", "completed"] as const) {
    if (ids[status].length === 0) continue;
    const { count } = await prisma.lodgingStay.updateMany({
      where: { id: { in: ids[status] } },
      data: { status },
    });
    changed += count;
  }
  return changed;
}

/** The stays that name a zone this server knows; the rest are swept on the home clock. */
async function ownStayZones(): Promise<string[]> {
  const rows = await prisma.lodgingStay.findMany({
    where: { stayZone: { not: null } },
    distinct: ["stayZone"],
    select: { stayZone: true },
  });
  const names = rows.flatMap((r) => (r.stayZone ? [r.stayZone] : []));
  const unknown = names.filter((n) => !isValidZone(n));
  if (unknown.length > 0) {
    logger.warn({ operation: "status_sweep_unknown_stay_zone", context: { zones: unknown } });
  }
  return names.filter(isValidZone);
}

/**
 * `all` revisits every trip (the hourly slot). `open` skips trips already
 * `completed`: the 5-minute flight-update tick would otherwise load the whole
 * trips x segments graph of every user 288 times a day to look at trips that
 * cannot change (forgejo#336); the hourly sweep still corrects those.
 */
export type TripSweepScope = "all" | "open";

async function sweepStatusesUnattributed(
  now: Date = clockNow(),
  tripScope: TripSweepScope = "all"
): Promise<{
  flights: number;
  cruises: number;
  lodging: number;
  rail: number;
  rentals: number;
  bus: number;
  ferry: number;
  trips: number;
}> {
  const arrivalCutoff = new Date(now.getTime() - FLIGHT_ARRIVAL_SLACK_HOURS * H);
  const trackedArrivalCutoff = new Date(now.getTime() - FLIGHT_TRACKED_ARRIVAL_WINDOW_HOURS * H);
  const departureCutoff = new Date(now.getTime() - FLIGHT_DEPARTURE_SLACK_HOURS * H);

  // Flights: scheduled -> flown (stale) and flown -> scheduled (future-dated)
  //
  // Split in two on 2026-09-03, over what `nextApiCheckAt` is set to.
  //
  // Clearing it unconditionally is what shut the door: `checkAndUpdate` only
  // looks at flights with a due check, so a leg that landed without its actual
  // times was never asked about again — by anything, ever. Measured on a real
  // account: every long-haul flight, because the two checks that could have
  // captured an arrival both fell on the day AFTER departure and were refused
  // by the free plan's date filter.
  //
  // So a flight that HAS its actual arrival is finished and the field is
  // cleared, as before. One that does not keeps a single late check, and
  // `finalArrivalLookup` clears the field whether that check succeeds or not.
  // "Exactly once" is therefore structural — the same field means "a last
  // attempt is outstanding" — rather than a new column nobody would maintain.
  //
  // Since 2026-10-03 a flight is stale on one of three grounds. Its actual
  // arrival is known and past (no slack: the observation is the answer). Or
  // nobody is following it and its scheduled arrival is an hour gone — a
  // tester saw a flight still "geplant" 2.5 h after landing under the old
  // six-hour rule. Or the live checks ARE following it (a check is due
  // within the hour) and even their window has run out. The middle case
  // leaves a followed flight alone on purpose: flipping it ends the polling
  // that is about to record a delayed arrival (the LO729 case, 2026-07-21).
  const notFollowed = {
    OR: [{ nextApiCheckAt: null }, { nextApiCheckAt: { lt: arrivalCutoff } }],
  };
  const staleWhere = {
    status: "scheduled",
    OR: [
      { actualArrival: { not: null, lte: now } },
      { AND: [{ arrivalTime: { not: null, lt: arrivalCutoff } }, notFollowed] },
      { arrivalTime: { not: null, lt: trackedArrivalCutoff } },
      { arrivalTime: null, departureTime: { not: null, lt: departureCutoff } },
    ],
  };
  const staleComplete = await prisma.flight.updateMany({
    where: { ...staleWhere, NOT: { actualArrival: null } },
    data: { status: "flown", lastModifiedBy: "status_sweep", nextApiCheckAt: null },
  });
  const staleMissingArrival = await prisma.flight.updateMany({
    where: { ...staleWhere, actualArrival: null },
    data: { status: "flown", lastModifiedBy: "status_sweep", nextApiCheckAt: now },
  });
  const staleFlights = {
    count: staleComplete.count + staleMissingArrival.count,
  };
  const futureFlown = await prisma.flight.updateMany({
    where: {
      status: "flown",
      // Only a flight that has not DEPARTED is contradictory. One that left
      // and landed early (live data, 2026-10-03) has its scheduled arrival
      // still ahead and is rightly flown.
      actualArrival: null,
      OR: [{ departureTime: { gt: now } }, { departureTime: null, arrivalTime: { gt: now } }],
    },
    data: { status: "scheduled", lastModifiedBy: "status_sweep" },
  });

  // Cruises and stays: day columns, asked per profile zone (ADR 0002 D4).
  let cruises = 0;
  let lodging = 0;
  const ownZones = await ownStayZones();
  // A stay that names no zone (or one this server does not know) is on the home clock.
  const homeZoneStays: Prisma.LodgingStayWhereInput = {
    OR: [{ stayZone: null }, { stayZone: { notIn: ownZones } }],
  };
  for (const { scope } of await profileZoneScopes()) {
    const counts = await sweepDayStatuses(scope);
    cruises += counts.cruises;
  }
  const homeZones = await profileZonesByUser();
  const homeSpans = await homeSpansByUser();
  lodging += await sweepHomeZoneStays(now, homeZoneStays, homeZones, homeSpans);
  for (const zone of ownZones) {
    lodging += await sweepStays(dayAnchorNow(zone, now), { stayZone: zone });
  }
  cruises += await sweepCruises(now, homeZones, homeSpans);

  // Rail journeys: the lodging split over two instants (`deriveRailStatus`).
  // No slack for the same reason as lodging — no legacy writer ever set this
  // column. An unknown arrival reads as the departure, as the deriver does.
  // A date-only ride is swept apart (`sweepClocklessRail`): its stored instants
  // are the starts of its days, and it is not over until the last day is.
  const clocked = { AND: [departureClockedWhere(), arrivalClockedWhere()] };
  const railToInProgress = await prisma.railJourney.updateMany({
    where: {
      ...clocked,
      status: { in: ["scheduled", "completed"] },
      departureTime: { lte: now },
      arrivalTime: { gt: now },
    },
    data: { status: "in_progress" },
  });
  const railToCompleted = await prisma.railJourney.updateMany({
    where: {
      ...clocked,
      status: { in: ["scheduled", "in_progress"] },
      OR: [{ arrivalTime: { lte: now } }, { arrivalTime: null, departureTime: { lte: now } }],
    },
    data: { status: "completed" },
  });
  const railToScheduled = await prisma.railJourney.updateMany({
    where: { status: { in: ["in_progress", "completed"] }, departureTime: { gt: now } },
    data: { status: "scheduled" },
  });
  const railClockless = await sweepClocklessRail(now);

  // Rentals: rail's split over the booked pickup and return (`deriveRentalStatus`).
  // A day-only return is swept apart (`sweepDayReturnRentals`): stored at its
  // day's start, it is not over until that day is — the rail rule.
  const timedReturn = { returnPrecision: { not: "day" } };
  const rentalToInProgress = await prisma.rentalBooking.updateMany({
    where: {
      ...timedReturn,
      status: { in: ["scheduled", "completed"] },
      pickupTime: { lte: now },
      returnTime: { gt: now },
    },
    data: { status: "in_progress" },
  });
  const rentalToCompleted = await prisma.rentalBooking.updateMany({
    where: {
      ...timedReturn,
      status: { in: ["scheduled", "in_progress"] },
      returnTime: { lte: now },
    },
    data: { status: "completed" },
  });
  const rentalDayReturns = await sweepDayReturnRentals(now);
  const rentalToScheduled = await prisma.rentalBooking.updateMany({
    where: { status: { in: ["in_progress", "completed"] }, pickupTime: { gt: now } },
    data: { status: "scheduled" },
  });

  // Bus rides: rail's split over the two instants (`deriveBusStatus`), the same
  // clocked/clockless division and for the same reason.
  const busToInProgress = await prisma.busJourney.updateMany({
    where: {
      ...clocked,
      status: { in: ["scheduled", "completed"] },
      departureTime: { lte: now },
      arrivalTime: { gt: now },
    },
    data: { status: "in_progress" },
  });
  const busToCompleted = await prisma.busJourney.updateMany({
    where: {
      ...clocked,
      status: { in: ["scheduled", "in_progress"] },
      OR: [{ arrivalTime: { lte: now } }, { arrivalTime: null, departureTime: { lte: now } }],
    },
    data: { status: "completed" },
  });
  const busToScheduled = await prisma.busJourney.updateMany({
    where: { status: { in: ["in_progress", "completed"] }, departureTime: { gt: now } },
    data: { status: "scheduled" },
  });
  const busClockless = await sweepClocklessBus(now);
  const ferryToInProgress = await prisma.ferryJourney.updateMany({
    where: {
      ...clocked,
      status: { in: ["scheduled", "completed"] },
      departureTime: { lte: now },
      arrivalTime: { gt: now },
    },
    data: { status: "in_progress" },
  });
  const ferryToCompleted = await prisma.ferryJourney.updateMany({
    where: {
      ...clocked,
      status: { in: ["scheduled", "in_progress"] },
      OR: [{ arrivalTime: { lte: now } }, { arrivalTime: null, departureTime: { lte: now } }],
    },
    data: { status: "completed" },
  });
  const ferryToScheduled = await prisma.ferryJourney.updateMany({
    where: { status: { in: ["in_progress", "completed"] }, departureTime: { gt: now } },
    data: { status: "scheduled" },
  });
  const ferryClockless = await sweepClocklessFerry(now);

  // Trips: recompute from segment date bounds, update diffs only. A trip's
  // days begin in its owner's profile zone (ADR 0002 D4, `tripStatusBounds`).
  const zoneOfUser = await profileZonesByUser();
  const spansOfUser = await homeSpansByUser();
  const trips = await prisma.trip.findMany({
    where: tripScope === "open" ? { status: { not: "completed" } } : undefined,
    orderBy: { id: "asc" },
    select: {
      id: true,
      userId: true,
      status: true,
      startDate: true,
      endDate: true,
      startZone: true,
      endZone: true,
      flights: { select: { departureTime: true, arrivalTime: true } },
      cruises: { select: { startDate: true, endDate: true, ...CRUISE_ZONE_SELECT } },
      lodgingStays: { select: { checkIn: true, checkOut: true, stayZone: true } },
      routes: {
        where: { kind: "roadtrip" },
        select: { stops: { select: { startDate: true, endDate: true } } },
      },
      railJourneys: { select: RAIL_CLOCK_SELECT },
      busJourneys: { select: RAIL_CLOCK_SELECT },
      ferryJourneys: { select: RAIL_CLOCK_SELECT },
      rentalBookings: {
        where: { status: { not: "cancelled" } },
        select: { pickupTime: true, returnTime: true },
      },
    },
  });
  let tripFlips = 0;
  for (const trip of trips) {
    // Same rule as the edit path and the explicit recompute — see
    // `tripStatusBounds`. The sweep loaded flights and cruises only, so a
    // hotel-only or hand-dated trip was invisible to it (AUD-024).
    const bounds = tripStatusBounds({
      flights: trip.flights,
      cruises: trip.cruises.map((c) => ({ ...c, ...cruiseEndZones(c.stops) })),
      lodgingStays: trip.lodgingStays.map((s) => ({ ...s, zone: s.stayZone })),
      roadtrips: trip.routes,
      // Bus rides carry rail's clock columns and join its bounds (spec 2026-10-07 §8).
      railJourneys: [...trip.railJourneys, ...trip.busJourneys, ...trip.ferryJourneys].map(
        rideStatusSpan
      ),
      rentals: trip.rentalBookings,
      ownStartDate: trip.startDate,
      ownEndDate: trip.endDate,
      ownStartZone: trip.startZone,
      ownEndZone: trip.endZone,
      zone: zoneOfUser.get(trip.userId) ?? "UTC",
      homeSpans: spansOfUser.get(trip.userId),
    });
    const derived = deriveTripStatus({ ...bounds, now });
    if (derived != null && derived !== trip.status) {
      await prisma.trip.update({ where: { id: trip.id }, data: { status: derived } });
      tripFlips++;
    }
  }

  const flights = staleFlights.count + futureFlown.count;
  const rail =
    railToInProgress.count + railToCompleted.count + railToScheduled.count + railClockless;
  const rentals =
    rentalToInProgress.count + rentalToCompleted.count + rentalToScheduled.count + rentalDayReturns;
  const ferry =
    ferryToInProgress.count + ferryToCompleted.count + ferryToScheduled.count + ferryClockless;
  const bus = busToInProgress.count + busToCompleted.count + busToScheduled.count + busClockless;
  if (flights + cruises + lodging + rail + rentals + bus + ferry + tripFlips > 0) {
    logger.info({
      operation: "status_sweep_done",
      context: { flights, cruises, lodging, rail, rentals, bus, ferry, trips: tripFlips },
    });
  }
  return { flights, cruises, lodging, rail, rentals, bus, ferry, trips: tripFlips };
}

/** Rides whose arrival carries a clock, or that have none at all. */
function arrivalClockedWhere() {
  return {
    OR: [{ arrPrecision: null }, { arrPrecision: { notIn: [...CLOCKLESS_PRECISIONS] } }],
  };
}

/**
 * The date-only rides (forgejo#132 item 17), re-derived one by one: "over" is
 * the end of the ride's last day on its station's calendar, which no SQL range
 * on the stored instant expresses. Only rides that may have changed are read —
 * not cancelled, and begun by now — so the set stays small.
 */
/**
 * A local day lasts at most 25 h, so a day-only return stored at its day's
 * start is certainly over 26 h later, wherever its station is.
 */
const DAY_RETURN_SETTLED_MS = 26 * 60 * 60 * 1000;

/**
 * The rentals with a day-only booked return whose status the per-row pass
 * may still have to change — bounded in the QUERY (fix round 3): not yet
 * completed or cancelled, already picked up, and a return day that may not
 * have ended yet. Older open ones are completed in bulk beside it, so the
 * pass reads a few rows per hour however long the history grows.
 */
export function dayReturnRentalsToDerive(now: Date) {
  return {
    returnPrecision: "day",
    status: { in: ["scheduled", "in_progress"] },
    pickupTime: { lte: now },
    returnTime: { gt: new Date(now.getTime() - DAY_RETURN_SETTLED_MS) },
  };
}

/** Rentals with a day-only booked return, each derived with its day's end. */
async function sweepDayReturnRentals(now: Date): Promise<number> {
  // Certainly over: the return day ended at least an hour ago in any zone.
  const settled = await prisma.rentalBooking.updateMany({
    where: {
      returnPrecision: "day",
      status: { in: ["scheduled", "in_progress"] },
      returnTime: { lte: new Date(now.getTime() - DAY_RETURN_SETTLED_MS) },
    },
    data: { status: "completed" },
  });
  const rentals = await prisma.rentalBooking.findMany({
    where: dayReturnRentalsToDerive(now),
    select: {
      id: true,
      status: true,
      pickupTime: true,
      returnTime: true,
      returnPrecision: true,
      returnTimezone: true,
    },
  });
  let changed = settled.count;
  for (const r of rentals) {
    const status = deriveRentalStatus({ ...r, current: r.status, now });
    if (status === r.status) continue;
    await prisma.rentalBooking.update({ where: { id: r.id }, data: { status } });
    changed += 1;
  }
  return changed;
}

async function sweepClocklessRail(now: Date): Promise<number> {
  const rides = await prisma.railJourney.findMany({
    where: {
      status: { in: ["scheduled", "in_progress"] },
      departureTime: { lte: now },
      OR: [
        { depPrecision: { in: [...CLOCKLESS_PRECISIONS] } },
        { arrPrecision: { in: [...CLOCKLESS_PRECISIONS] } },
      ],
    },
    select: {
      id: true,
      status: true,
      departureTime: true,
      arrivalTime: true,
      depTimezone: true,
      arrTimezone: true,
      depPrecision: true,
      arrPrecision: true,
    },
  });
  let changed = 0;
  for (const ride of rides) {
    const status = deriveRailStatus({
      ...ride,
      current: ride.status,
      now,
      endsAt: rideEndsAt(ride),
    });
    if (status === ride.status) continue;
    await prisma.railJourney.update({ where: { id: ride.id }, data: { status } });
    changed += 1;
  }
  return changed;
}

/**
 * The date-only bus rides, re-derived one by one as rail's are (forgejo#132
 * item 17): "over" is the end of the ride's last day on its terminal's
 * calendar, which no SQL range on the stored instant expresses. Only rides that may have changed are read —
 * not cancelled, and begun by now — so the set stays small.
 */
async function sweepClocklessBus(now: Date): Promise<number> {
  const rides = await prisma.busJourney.findMany({
    where: {
      status: { in: ["scheduled", "in_progress"] },
      departureTime: { lte: now },
      OR: [
        { depPrecision: { in: [...CLOCKLESS_PRECISIONS] } },
        { arrPrecision: { in: [...CLOCKLESS_PRECISIONS] } },
      ],
    },
    select: {
      id: true,
      status: true,
      departureTime: true,
      arrivalTime: true,
      depTimezone: true,
      arrTimezone: true,
      depPrecision: true,
      arrPrecision: true,
    },
  });
  let changed = 0;
  for (const ride of rides) {
    const status = deriveBusStatus({
      ...ride,
      current: ride.status,
      now,
      endsAt: rideEndsAt(ride),
    });
    if (status === ride.status) continue;
    await prisma.busJourney.update({ where: { id: ride.id }, data: { status } });
    changed += 1;
  }
  return changed;
}

async function sweepClocklessFerry(now: Date): Promise<number> {
  const rides = await prisma.ferryJourney.findMany({
    where: {
      status: { in: ["scheduled", "in_progress"] },
      departureTime: { lte: now },
      OR: [
        { depPrecision: { in: [...CLOCKLESS_PRECISIONS] } },
        { arrPrecision: { in: [...CLOCKLESS_PRECISIONS] } },
      ],
    },
    select: {
      id: true,
      status: true,
      departureTime: true,
      arrivalTime: true,
      depTimezone: true,
      arrTimezone: true,
      depPrecision: true,
      arrPrecision: true,
    },
  });
  let changed = 0;
  for (const ride of rides) {
    const status = deriveBusStatus({
      ...ride,
      current: ride.status,
      now,
      endsAt: rideEndsAt(ride),
    });
    if (status === ride.status) continue;
    await prisma.ferryJourney.update({ where: { id: ride.id }, data: { status } });
    changed += 1;
  }
  return changed;
}

/** sweepStatuses, with every entry it changes recorded as `auto_update` in the change ledger. */
export const sweepStatuses = (
  ...args: Parameters<typeof sweepStatusesUnattributed>
): ReturnType<typeof sweepStatusesUnattributed> =>
  withChangeSource("auto_update", () => sweepStatusesUnattributed(...args));
