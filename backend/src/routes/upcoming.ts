import { now as clockNow } from "../shared/time/clock";
import { Router, Response, NextFunction } from "express";
import { prisma } from "../db";
import { authenticate, AuthRequest } from "../middleware/auth";
import { getCachedAirports } from "../services/airportCache";
import { airportDisplayName } from "../utils/airportDisplay";
import { stayStartsAt } from "../utils/stayInstant";
import type { DomainKey } from "../shared/domains";
import { loadVisibleDomains } from "../services/domainVisibility";
import { CLOCKLESS_PRECISIONS, endHasClock, rideEndsAt } from "../shared/railClock";
import { groupRailLegs } from "../shared/railJourneyGrouping";
import {
  cruiseStopDays,
  dayOf,
  daysUntilDay,
  todayFor,
  widgetDays,
} from "../services/entryDay/entryDay";
import { localDateOf } from "../shared/time/travelDay";
import { nextBus } from "../services/bus/upcoming";
import { nextFerry } from "../services/ferry/upcoming";
import type { BusTimes } from "../schemas/times";
import { RAIL_GROUPING_SELECT } from "../services/rail/railGroupingSelect";
import { railTimes } from "../services/rail/timesDto";

// No rate limiter, and deliberately so — for the same reason `stats.ts` has
// none, arrived at from the other side. This route exists BECAUSE the tab strip
// would otherwise make one call per domain; it is the consolidation. Its whole
// cost is four `findFirst`s with `take: 1` on indexed date columns, and it is
// on the render path of the dashboard the user opens first, so a per-user cap
// would fire on ordinary navigation and buy nothing.
const router = Router();
router.use(authenticate);

/**
 * What the dashboard's tab strip shows on the right: the next thing that has
 * not happened yet, per domain, plus the trip it belongs to.
 *
 * Why one route rather than four calls from the client: the strip sits ABOVE
 * the tabs and must not depend on which tab happens to have loaded its data.
 * The flight tab knows its flights, the cruise tab its cruises — the strip
 * knows neither, and asking every tab to publish an "upcoming" upwards is how
 * four slightly different definitions of "next" come about.
 *
 * "Upcoming" is a DATE in the future, never a stored status: the nightly sweep
 * only reverts strictly-future rows, so an imported row still marked as past
 * would drop out of a status filter while its date says otherwise. That is the
 * same rule `GET /flights/next` follows, and this route keeps it identical
 * rather than inventing a second one. Cancelled rows are excluded, because a
 * cancellation is a statement about the future, not a stale status.
 */

/** One upcoming entry. `domain` discriminates what `primary`/`secondary` mean. */
export interface UpcomingEntry {
  domain: DomainKey | "trip";
  id: string;
  /** ISO instant this starts — departure, embarkation, check-in, trip start. */
  startsAt: string;
  /**
   * Rail, bus and ferry: `day` when the ride was logged without a clock — `startsAt` is
   * then the start of that day at the station, not a departure time
   * (forgejo#132 item 17). Absent on the other domains.
   */
  startsAtPrecision?: "minute" | "day";
  /** Rail, bus and ferry: the ride's ends on their stations', terminals' or ports' clocks. */
  times?: BusTimes;
  /**
   * The row a click should OPEN, which is not always `id`: a stay has no page
   * of its own, so its target is the lodging whose page lists it. Always set,
   * so the strip has one rule (`<domain route>/<detailId>`) rather than a
   * per-domain special case — the strip used to link to the domain's LIST,
   * which made the entry a signpost to a page the reader then had to search
   * (#314).
   */
  detailId: string;
  /** The trip this belongs to, when it has one. Named so the strip can show it. */
  tripId: string | null;
  /**
   * That trip's NAME, so the strip can say which journey the entry is part of.
   * The id alone only supported the link — a reader could not see that the next
   * flight belongs to "Tokyo · Japan" (owner, 2026-08-14). Null when the entry
   * stands alone, and on a trip entry itself, whose `primary` IS the name.
   */
  tripName: string | null;
  /** The headline: "MUC → VIE", a ship, a hotel, a trip name. */
  primary: string;
  /** The qualifier under it: flight number, cruise line, city, destination. Empty when there is none. */
  secondary: string | null;
  /**
   * Internal, never sent: the last local day of a spanned entry (trip, cruise, stay), for the
   * widget's `days7.travelDay`.
   */
  endDay?: string | null;
  /** Internal, never sent: the stored first local day of a stay, in the same calendar as `endDay`. */
  spanStartDay?: string | null;
  /** Internal, never sent: a cruise's stops, so `days7` counts its days like the cruise row. */
  cruiseStops?: Parameters<typeof cruiseStopDays>[0];
}

function iso(date: Date | null): string | null {
  return date ? date.toISOString() : null;
}

async function nextFlight(userId: string): Promise<UpcomingEntry | null> {
  const flight = await prisma.flight.findFirst({
    where: { userId, status: { not: "cancelled" }, departureTime: { gte: clockNow() } },
    orderBy: [{ departureTime: "asc" }, { id: "asc" }],
    select: {
      id: true,
      airlineIata: true,
      airline: true,
      flightNumber: true,
      depIata: true,
      arrIata: true,
      departureTime: true,
      tripId: true,
      trip: { select: { name: true } },
    },
  });
  const startsAt = iso(flight?.departureTime ?? null);
  if (!flight || !startsAt) return null;

  // Readable names where we have them, codes otherwise — the same batched
  // lookup the map overlays use, so the strip reads "München → Wien" rather
  // than two codes the reader has to decode. NOT `city`: that is OurAirports'
  // municipality, which put "Ferno" on a Malpensa flight (#332). See
  // `utils/airportDisplay.ts` for why the field cannot be repaired in place.
  const codes = [flight.depIata, flight.arrIata].filter((c): c is string => !!c);
  const airports = codes.length ? await getCachedAirports(codes) : new Map();
  const end = (code: string | null): string => {
    if (!code) return "—";
    return airportDisplayName(airports.get(code.toUpperCase())) ?? code;
  };

  // "LH" + "LH2280" reads "LH LH2280" if joined blindly — most stored flight
  // numbers already carry their carrier prefix, so the code is only prepended
  // when it is actually missing.
  const carrier = flight.airlineIata ?? flight.airline;
  const number = flight.flightNumber;
  const secondary =
    number && carrier && !number.toUpperCase().startsWith(carrier.toUpperCase())
      ? `${carrier} ${number}`
      : (number ?? carrier ?? null);

  return {
    domain: "flight",
    id: flight.id,
    detailId: flight.id,
    startsAt,
    tripId: flight.tripId,
    tripName: flight.trip?.name ?? null,
    primary: `${end(flight.depIata)} → ${end(flight.arrIata)}`,
    secondary,
  };
}

async function nextCruise(userId: string): Promise<UpcomingEntry | null> {
  const cruise = await prisma.cruise.findFirst({
    where: { userId, status: { not: "cancelled" }, startDate: { gte: clockNow() } },
    orderBy: [{ startDate: "asc" }, { id: "asc" }],
    select: {
      id: true,
      startDate: true,
      endDate: true,
      stops: { select: { dayNumber: true, date: true, stopDate: true, isAtSea: true } },
      tripId: true,
      cruiseLine: true,
      shipNameOverride: true,
      trip: { select: { name: true } },
      ship: { select: { name: true } },
      departurePort: { select: { name: true } },
    },
  });
  const startsAt = iso(cruise?.startDate ?? null);
  if (!cruise || !startsAt) return null;

  return {
    domain: "cruise",
    id: cruise.id,
    detailId: cruise.id,
    startsAt,
    endDay: dayOf(cruise.endDate),
    cruiseStops: cruise.stops,
    tripId: cruise.tripId,
    tripName: cruise.trip?.name ?? null,
    primary: cruise.ship?.name ?? cruise.shipNameOverride ?? cruise.cruiseLine ?? "—",
    secondary: cruise.departurePort?.name ?? cruise.cruiseLine ?? null,
  };
}

async function nextStay(userId: string): Promise<UpcomingEntry | null> {
  // Query from the START of the current UTC day, not from `now`: the old
  // `checkIn >= now` filter dropped a stay checking in TODAY the moment
  // midnight passed — the exact stay the banner is most useful for. The JS
  // filter below then applies the time-refined instant.
  //
  // And one day EARLIER than that, because the stored `checkIn` is a day in the
  // hotel's calendar while this filter counts in UTC, and the conversion only
  // happens below (AUD-099). A Los Angeles hotel with a check-in stored on the
  // 1st at 22:30 local begins at 05:30 UTC on the 2nd — so at 02:00 UTC on the
  // 2nd it is still three and a half hours away, and a filter starting at that
  // day's UTC midnight had already dropped it. One day covers every zone: the
  // extremes are UTC-12 and UTC+14, and the eastern side needs no margin
  // because a later stored day sorts in anyway.
  const windowStart = clockNow();
  windowStart.setUTCHours(0, 0, 0, 0);
  windowStart.setUTCDate(windowStart.getUTCDate() - 1);
  const stays = await prisma.lodgingStay.findMany({
    where: { userId, status: { not: "cancelled" }, checkIn: { gte: windowStart } },
    orderBy: [{ checkIn: "asc" }, { id: "asc" }],
    // The bound is on CANDIDATES, and the instant filter below discards some of
    // them, so it has to be wider than the one row this function returns —
    // a day of already-started stays must not crowd out the next real one.
    take: 20,
    select: {
      id: true,
      checkIn: true,
      checkOut: true,
      checkInTime: true,
      tripId: true,
      trip: { select: { name: true } },
      lodging: {
        select: { id: true, name: true, city: true, country: true, lat: true, lon: true },
      },
    },
  });

  const now = clockNow().getTime();
  const upcoming = stays
    .filter((s): s is (typeof stays)[number] & { checkIn: Date } => s.checkIn !== null)
    .map((s) => ({
      stay: s,
      instant: stayStartsAt({
        checkIn: s.checkIn,
        checkInTime: s.checkInTime,
        lat: s.lodging.lat,
        lon: s.lodging.lon,
      }),
    }))
    .filter((s) => s.instant.getTime() >= now)
    .sort((a, b) => a.instant.getTime() - b.instant.getTime())[0];
  if (!upcoming) return null;

  const { stay, instant } = upcoming;
  return {
    domain: "lodging",
    id: stay.id,
    // The stay's own page does not exist — `/lodging/:id` is the HOUSE, and it
    // lists the stays. So the target is the lodging, not the stay.
    detailId: stay.lodging.id,
    startsAt: instant.toISOString(),
    endDay: dayOf(stay.checkOut),
    spanStartDay: dayOf(stay.checkIn),
    tripId: stay.tripId,
    tripName: stay.trip?.name ?? null,
    primary: stay.lodging.name,
    secondary: stay.lodging.city ?? stay.lodging.country ?? null,
  };
}

/** The widest a station's day can start before the instant it is read at. */
const DAY_WINDOW_MS = 38 * 60 * 60 * 1000;

const RAIL_CANDIDATE_PAGE = 50;

/**
 * The first ride that has not left. A timed train is a candidate only from
 * now on, and the clockless ones from the widest day window; candidates are
 * paged, because reading a fixed 20 rows from 38 h ago and filtering the
 * departed ones afterwards let a busy day of trains hide every later ride.
 */
async function findNextRail(userId: string, now: Date) {
  let cursor: string | undefined;
  for (;;) {
    const rides = await prisma.railJourney.findMany({
      where: {
        userId,
        status: { not: "cancelled" },
        OR: [
          { departureTime: { gte: now } },
          {
            depPrecision: { in: [...CLOCKLESS_PRECISIONS] },
            departureTime: { gte: new Date(now.getTime() - DAY_WINDOW_MS) },
          },
        ],
      },
      orderBy: [{ departureTime: "asc" }, { id: "asc" }],
      take: RAIL_CANDIDATE_PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: {
        id: true,
        bookingId: true,
        depStationName: true,
        arrStationName: true,
        trainCategory: true,
        trainNumber: true,
        operator: true,
        departureTime: true,
        depTimezone: true,
        depPrecision: true,
        actualDepartureTime: true,
        arrivalTime: true,
        arrTimezone: true,
        arrPrecision: true,
        actualArrivalTime: true,
        tripId: true,
        trip: { select: { name: true } },
      },
    });
    const ride = rides.find((r) =>
      endHasClock(r.depPrecision)
        ? r.departureTime.getTime() >= now.getTime()
        : rideEndsAt({
            ...r,
            arrivalTime: null,
            arrTimezone: null,
            arrPrecision: null,
          }).getTime() > now.getTime()
    );
    if (ride) return ride;
    if (rides.length < RAIL_CANDIDATE_PAGE) return null;
    cursor = rides[rides.length - 1].id;
  }
}

/**
 * The next train (spec 2026-09-25-rail-domain). The departure is a real
 * instant — the server read the ticket's clock in the station's zone — so the
 * date rule is the flight's, unchanged. Asked only while rail is VISIBLE — the
 * user's switch and the instance's beta switch together (see the route below).
 *
 * A ride logged date-only (forgejo#132 item 17) is stored at the START of its
 * day, which is not when it leaves: it stays upcoming until that day is over
 * at its station, and says `startsAtPrecision: "day"`, so a countdown counts
 * days and never shows the midnight as a departure time.
 */
async function nextRail(userId: string): Promise<UpcomingEntry | null> {
  const ride = await findNextRail(userId, clockNow());
  if (!ride) return null;
  const legs = await remainingRideLegs(userId, ride);
  const trains = legs
    .map((leg) => [leg.trainCategory, leg.trainNumber].filter(Boolean).join(" "))
    .filter(Boolean);
  const last = legs[legs.length - 1];
  return {
    domain: "rail",
    id: ride.id,
    detailId: ride.id,
    startsAt: ride.departureTime.toISOString(),
    startsAtPrecision: endHasClock(ride.depPrecision) ? "minute" : "day",
    // The ride from its first station to where it ENDS. Without `times` a
    // date-only train carried only `startsAt`, the start of its day, and a
    // countdown had no station day to count to.
    times: railTimes({
      departureTime: ride.departureTime,
      depTimezone: ride.depTimezone,
      depPrecision: ride.depPrecision,
      actualDepartureTime: ride.actualDepartureTime,
      arrivalTime: last.arrivalTime,
      arrTimezone: last.arrTimezone,
      arrPrecision: last.arrPrecision,
      actualArrivalTime: last.actualArrivalTime,
    }),
    tripId: ride.tripId,
    tripName: ride.trip?.name ?? null,
    primary: `${ride.depStationName} → ${last.arrStationName}`,
    secondary: trains.length > 0 ? trains.join(" · ") : ride.operator || null,
  };
}

interface NextRailLeg {
  id: string;
  bookingId: string | null;
  arrStationName: string;
  trainCategory: string | null;
  trainNumber: string | null;
  arrivalTime: Date | null;
  arrTimezone: string | null;
  arrPrecision: string | null;
  actualArrivalTime: Date | null;
}

/**
 * The train `next` and the trains after it on the same RIDE (forgejo#210):
 * a ride with changes is named from where it starts to where it ENDS, not to
 * the station it changes at. Which trains form a ride is `groupRailLegs`'
 * answer — the rail list's rule, never a second one. Grouping never crosses a
 * booking, so the booking is all that is read; a train without one is a ride
 * of its own. When the ride is already under way, the rest of it is what is
 * next — from the station the next train leaves.
 */
async function remainingRideLegs(userId: string, next: NextRailLeg): Promise<NextRailLeg[]> {
  if (next.bookingId === null) return [next];
  const siblings = await prisma.railJourney.findMany({
    where: { userId, bookingId: next.bookingId, status: { not: "cancelled" } },
    select: {
      ...RAIL_GROUPING_SELECT,
      trainCategory: true,
      trainNumber: true,
      arrTimezone: true,
      actualArrivalTime: true,
    },
  });
  const ride = groupRailLegs(siblings).find((group) => group.some((leg) => leg.id === next.id));
  if (!ride) return [next];
  return ride.slice(ride.findIndex((leg) => leg.id === next.id));
}

/**
 * The next rental pickup (spec 2026-10-01-rental-domain-design §8). The pickup
 * is a real instant — the server read the booking's clock in the station's
 * zone — so the countdown is the flight's rule, unchanged.
 */
async function nextRental(userId: string): Promise<UpcomingEntry | null> {
  const rental = await prisma.rentalBooking.findFirst({
    where: { userId, status: { not: "cancelled" }, pickupTime: { gte: clockNow() } },
    orderBy: [{ pickupTime: "asc" }, { id: "asc" }],
    select: {
      id: true,
      provider: true,
      pickupStationName: true,
      vehicleClass: true,
      vehicleExample: true,
      pickupTime: true,
      tripId: true,
      trip: { select: { name: true } },
    },
  });
  if (!rental) return null;
  return {
    domain: "rental",
    id: rental.id,
    detailId: rental.id,
    startsAt: rental.pickupTime.toISOString(),
    tripId: rental.tripId,
    tripName: rental.trip?.name ?? null,
    primary: `${rental.provider} · ${rental.pickupStationName}`,
    secondary: rental.vehicleClass ?? rental.vehicleExample ?? null,
  };
}

async function nextTrip(userId: string): Promise<UpcomingEntry | null> {
  const trip = await prisma.trip.findFirst({
    where: { userId, status: { not: "cancelled" }, startDate: { gte: clockNow() } },
    orderBy: [{ startDate: "asc" }, { id: "asc" }],
    select: { id: true, name: true, startDate: true, endDate: true, destinationLabel: true },
  });
  const startsAt = iso(trip?.startDate ?? null);
  if (!trip || !startsAt) return null;

  return {
    domain: "trip",
    id: trip.id,
    detailId: trip.id,
    startsAt,
    endDay: dayOf(trip.endDate),
    tripId: trip.id,
    // Not repeated: on a trip entry the name IS the headline.
    tripName: null,
    primary: trip.name,
    secondary: trip.destinationLabel,
  };
}

/**
 * GET /api/v1/upcoming
 *
 * `entries` holds at most one entry per domain, soonest first, and ONLY for
 * domains the user can SEE — switched on by the user AND not hidden by the
 * instance's beta switch (`services/domainVisibility.ts`). A disabled domain
 * must not surface anywhere (CLAUDE.md's domain-gating rule), and enforcing
 * that here means a client cannot forget to: this route used to apply only the
 * user's half and leave the beta half to the client, so a client without that
 * check showed the next train on an instance whose rail is off (forgejo#132
 * item 18). Trips are always considered: a trip is the frame around the
 * others, not a domain of its own.
 */
router.get("/", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = req.userId!;
    // No settings row is a fresh account, which the schema defaults to
    // flights — `visibleDomainKeys` matches the column default rather than
    // guessing "all".
    const enabled = new Set(await loadVisibleDomains(userId));

    const found = await Promise.all([
      enabled.has("flight") ? nextFlight(userId) : null,
      enabled.has("cruise") ? nextCruise(userId) : null,
      enabled.has("lodging") ? nextStay(userId) : null,
      enabled.has("rail") ? nextRail(userId) : null,
      enabled.has("bus") ? nextBus(userId) : null,
      enabled.has("ferry") ? nextFerry(userId) : null,
      enabled.has("rental") ? nextRental(userId) : null,
      nextTrip(userId),
    ]);

    const entries = found
      .filter((entry): entry is UpcomingEntry => entry !== null)
      .sort((a, b) => a.startsAt.localeCompare(b.startsAt));

    // The countdown is the server's (ADR 0004, S1): today on the traveller's wall against the
    // entry's first day — the departure place's clock where `times` carries one, else the
    // instant read in the traveller's own zone. No client subtracts days.
    const today = await todayFor(userId, req.header("x-client-zone") ?? null);
    res.json({
      success: true,
      data: {
        today,
        entries: entries.map(({ endDay, spanStartDay, cruiseStops, ...e }) => {
          const startDay = e.times?.departure
            ? e.times.departure.local.slice(0, 10)
            : e.domain === "trip" || e.domain === "cruise"
              ? // A date anchor (UTC midnight of the local day), not an instant: reading it in
                // another zone would move the day.
                e.startsAt.slice(0, 10)
              : localDateOf(Date.parse(e.startsAt), today.zone);
          return {
            ...e,
            daysUntil: daysUntilDay(startDay, today.date),
            days7: widgetDays(
              today,
              spanStartDay ?? startDay,
              endDay,
              cruiseStops && cruiseStopDays(cruiseStops)
            ),
          };
        }),
      },
    });
  } catch (error) {
    next(error);
  }
});

export default router;
