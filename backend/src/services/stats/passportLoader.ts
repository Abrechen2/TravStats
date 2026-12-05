/**
 * Everything the passport needs from the database, read once.
 *
 * `buildPassport` is a pure function so it can be unit-tested against
 * hand-written rows; this is the file that goes and gets those rows. The split
 * is deliberate and predates this module — it just used to live inside
 * `routes/stats.ts`, which is how a route file grew past its size limit while
 * holding the country rules the design put in `services/stats/`.
 *
 * Nothing here decides anything. Which stay proves a country, which tier a
 * ground segment gets, whether a house with no stay counts — all of that is
 * `shared/countryEvidence.ts` and `services/stats/passport.ts`. This file only
 * chooses WHICH rows to hand them, and the one judgement in that choice
 * (`visited: false` is a bookmark, not a visit) is named where it is made.
 */

import { collapseCountryDays } from "../countryDays/distinct";
import type { Prisma } from "../../prisma";
import { prisma } from "../../db";
import { getCachedAirports } from "../airportCache";
import { countableFlightWhere } from "../../shared/flightCounting";
import { allHomeAirports } from "../../utils/homeAirport";
import { loadHomePeriods } from "../home/homeStore";
import type { HomePeriod } from "../../utils/homeAirport";
import { normalizeFlightTimeUtc, type FlightTimeSemantics } from "../../utils/timezone";
import { departureDayOf } from "../../utils/stats/departureClock";
import { profileZoneOf } from "../../shared/time/profileZone";
import { countryThresholdFor } from "../countryThresholdResolver";
import {
  FLIGHT_CLOCK_SELECT,
  buildTzMap,
  flightEndZone,
  withDepartureClock,
} from "./departureClock";
import { buildPassport, type PassportExtras } from "./passport";
import { loadGroundContacts, loadPassportTrips } from "./passportTrackGround";
import { countableCruiseWhere } from "../../shared/cruiseCounting";
import { classifyVisit } from "../../shared/placeCounting";
import { localDay } from "../../shared/time/instant";
import { isValidZone } from "../../shared/time/zonedParts";
import { loadRoadtripStations } from "./roadtripEvidenceLoader";
import { loadRailEnds } from "./railEvidenceLoader";
import { loadBusEnds } from "./busEvidence";
import { loadFerryEnds } from "./ferryEvidence";
import { loadVisibleDomains } from "../domainVisibility";
import { applyCountryOverrides } from "./countryOverrides";
import { listCountryOverrides } from "./countryOverrideStore";
import { clampPassportToYear, dayInYear, scopeOverrides } from "./passportYear";

/**
 * The airport codes a passport-shaped flight row touches, deduplicated.
 *
 * IATA only, deliberately: `buildPassport` keys its airports by that code and
 * an ICAO fallback would file the same airport twice under two names.
 */
export function passportAirportCodes(
  flights: readonly { depIata: string | null; arrIata: string | null }[]
): string[] {
  return [
    ...new Set(
      flights.flatMap((f) => [f.depIata, f.arrIata]).filter((c): c is string => Boolean(c))
    ),
  ];
}

/**
 * A stored flight time as a REAL instant, or null when the row holds none.
 *
 * `normalizeFlightTimeUtc` answers the timezone half; the DATE_ONLY cut is
 * added here for the same reason `tzAwareDurationMinutes` makes it — those rows
 * carry a 12:00 placeholder, and a placeholder minus a placeholder is a
 * plausible-looking ground time that nobody measured. `Abstention is a result`:
 * the country then reports `unknown`, which is what it is.
 */
function realInstant(
  stored: Date | null,
  semantics: FlightTimeSemantics,
  airportTz: string | null
): Date | null {
  if (semantics === "DATE_ONLY") return null;
  return normalizeFlightTimeUtc(stored, semantics, airportTz);
}

/** Country per airport code, as the catalogue holds it. */
export async function loadAirportCountries(codes: string[]): Promise<Map<string, string | null>> {
  // One catalogue lookup for every end of every flight. A failure here costs
  // the countries, so it is reported rather than swallowed into an empty
  // passport that looks like someone who has never flown.
  const airports = codes.length > 0 ? await getCachedAirports(codes) : new Map();
  return new Map<string, string | null>(
    [...airports.entries()].map(([code, data]) => [code, data?.country ?? null])
  );
}

/** Every home airport the user ever had, newest period first — membership, not just the primary. */
export async function loadHomeIatas(
  userId: string,
  periods?: Promise<HomePeriod[]>
): Promise<string[]> {
  return allHomeAirports(await (periods ?? loadHomePeriods(userId)));
}

/**
 * The countries the user lives or lived in, for `buildPassport`'s home rule
 * (forgejo#299): the home airports' countries of every period that has begun
 * by `today`. A period that starts later is a plan, and a plan proves nothing.
 * Read from the airports because the residence carries coordinates only.
 */
export async function loadHomeCountries(
  userId: string,
  today: string,
  periods?: Promise<HomePeriod[]>
): Promise<string[]> {
  const begun = (await (periods ?? loadHomePeriods(userId))).filter((p) => p.fromDate <= today);
  const countries = await loadAirportCountries(allHomeAirports(begun));
  return [...new Set([...countries.values()].filter((c): c is string => Boolean(c)))];
}

/**
 * Build the whole passport for a user.
 *
 * Shared with `/stats/wrapped` so its "new countries this year" comes from the
 * same object `/stats/passport` publishes. Deriving that number a second time
 * from the flight list would make the story disagree with the passport on an
 * account with a cruise — which is precisely the drift #42 is about.
 */
/**
 * The flight columns the passport reads.
 *
 * Exported so a caller that is ALREADY loading flights can select at least
 * these and hand them over, instead of making this function scan the table a
 * second time inside the same request — see the `prefetchedFlights` parameter
 * (forgejo#49).
 */
export const PASSPORT_FLIGHT_SELECT = {
  ...FLIGHT_CLOCK_SELECT,
  depLat: true,
  depLon: true,
  arrLat: true,
  arrLon: true,
  departureTime: true,
  arrivalTime: true,
  arrTimeSemantics: true,
  status: true,
} as const;

/**
 * What the passport needs of a flight, DERIVED from the select above rather
 * than written out again — a hand-copied shape is a second description that
 * drifts the first time a column changes.
 */
export type PassportLoaderFlight = Prisma.FlightGetPayload<{
  select: typeof PASSPORT_FLIGHT_SELECT;
}>;

/**
 * @param prefetchedFlights rows the caller has already read for its own
 *   purposes, with the same `where` this would use — every countable flight of
 *   that user. Passing them saves a whole table scan; passing a NARROWER set
 *   would silently shrink the passport, so the contract is the full countable
 *   list or nothing.
 */
/**
 * Which evidence sources a caller reads. Default: all of them, which is what
 * the passport page asks for. The country badges ask for less
 * (`utils/achievementCountries.ts`): rail and roadtrip only while that domain
 * is visible to the user, and never a place or a track, because a badge is
 * earned from curated travel records only. A source that is not read proves
 * nothing AND lifts no tier — the fold never sees it — which is the point of
 * leaving it out here rather than filtering rows afterwards.
 */
export interface PassportSources {
  rail?: boolean;
  /** Omitted: read while the user sees the bus domain */
  bus?: boolean;
  /** Omitted: read while the user sees the ferry domain */
  ferry?: boolean;
  roadtrip?: boolean;
  place?: boolean;
  track?: boolean;
}

/**
 * A place visit's evidence day, on the PLACE's calendar (ADR 0002 D4) and as
 * UTC midnight, the carrier the fold reads its day and year from. `visitedAt`
 * is a mixed legacy column that may hold the instant itself, so a New Year's
 * morning in Tokyo was filed under the old year; it is only the fallback for
 * a visit the backfill has not reached.
 */
export function placeVisitAt(v: {
  visitedAt: Date | null;
  visitedAtUtc: Date | null;
  visitedZone: string | null;
}): Date | null {
  if (v.visitedAtUtc && v.visitedZone && isValidZone(v.visitedZone)) {
    return new Date(`${localDay(v.visitedAtUtc, v.visitedZone)}T00:00:00.000Z`);
  }
  return v.visitedAt;
}

/**
 * Flights as `buildPassport` reads them — exported for the companion figures
 * (`services/companions/companionCountries.ts`), which fold a SUBSET of them.
 *
 * The calendar day each flight belongs to, at the DEPARTURE airport's clock.
 * The tiers ask whether a night passed between landing somewhere and taking
 * off again, and that question only has an answer on a local clock: a 23:30
 * arrival in Tokyo is already the next UTC day, so a UTC comparison would
 * report an overnight for a two-hour connection. `withDepartureClock` is the
 * same resolution every other "when did I fly" figure on this server goes
 * through — deriving the timezone a second time here is exactly the drift
 * #42 is about. The ICAO columns are selected only to feed it.
 */
/**
 * The ARRIVAL clock as well, which `withDepartureClock` deliberately does not
 * carry. A ground time is landing-here to taking-off-again, so it needs both
 * ends resolved to real instants (spec §3.4b), which is what `realInstant`
 * above does.
 *
 * A second `buildTzMap` pass rather than a rewrite of `withDepartureClock`:
 * both read the same `getCachedAirports` cache, and widening that helper would
 * touch every "when did I fly" figure on the server for one new column here.
 */
export async function passportFlightsOf<T extends PassportLoaderFlight>(flights: T[]) {
  const [dated, tzMap] = await Promise.all([withDepartureClock(flights), buildTzMap(flights)]);
  return dated.map((f) => ({
    ...f,
    localDay: departureDayOf(f),
    departureInstant: realInstant(f.departureTime, f.depTimeSemantics, f.depTimezone),
    arrivalInstant: realInstant(
      f.arrivalTime,
      f.arrTimeSemantics as FlightTimeSemantics,
      flightEndZone(f.arrTimezone, tzMap, f.arrIata, f.arrIcao)
    ),
  }));
}

/**
 * How much of the account the passport covers. `year` (companion-redesign C4)
 * limits it to the evidence of one calendar year — see `./passportYear.ts` for
 * what that means per source and which records no year can claim. Omitted: the
 * lifetime passport, exactly as before.
 *
 * `prefetchedFlights` stays the FULL countable list under a year too: the
 * travel chain is graded on every leg before the year is cut, so a trip over
 * New Year keeps its destination. A caller such as `/stats/hero` therefore
 * calls `loadPassport(userId, flights, {}, { year })` with its unfiltered rows.
 */
export interface PassportOptions {
  year?: number;
}

export async function loadPassport(
  userId: string,
  prefetchedFlights?: PassportLoaderFlight[],
  sources: PassportSources = {},
  options: PassportOptions = {}
): Promise<ReturnType<typeof buildPassport>> {
  const { year } = options;
  const readRail = sources.rail ?? true;
  const readRoadtrip = sources.roadtrip ?? true;
  const readPlace = sources.place ?? true;
  const readTrack = sources.track ?? true;
  // Bus is the one source the page itself gates (forgejo#265): a ride proves a
  // country only while the bus domain is visible to this user.
  const visibleDomains =
    sources.bus === undefined || sources.ferry === undefined
      ? await loadVisibleDomains(userId)
      : [];
  const readBus = sources.bus ?? visibleDomains.includes("bus");
  const readFerry = sources.ferry ?? visibleDomains.includes("ferry");
  // One clock for the whole load, so two evidence sources cannot disagree
  // about whether a visit has happened yet.
  const now = new Date();

  const flights =
    prefetchedFlights ??
    (await prisma.flight.findMany({
      where: { userId, ...countableFlightWhere() },
      select: PASSPORT_FLIGHT_SELECT,
    }));

  const [passportFlights, profile] = await Promise.all([
    passportFlightsOf(flights),
    // "This year" for `isNew` is the user's own year (ADR 0002 D4), now that
    // every stamp is dated on a local day rather than a UTC one (forgejo#273).
    profileZoneOf(userId),
  ]);

  /**
   * Evidence beyond landings — Forgejo #42, owner's decision 2026-08-31.
   *
   * A cruise that CALLED at a port and a place the user recorded visiting both
   * prove presence. Only sailed cruises count, the same cut rule 1 makes for
   * flights, and a place joins on its resolved `isoCountryCode` because
   * "Deutschland" and "Germany" are one country and only the code knows that.
   */
  // One read of the settings row for both the home airports and the home
  // countries (forgejo#383, PERF-27).
  const homePeriods = loadHomePeriods(userId);
  const tripsRead = loadPassportTrips(userId);
  // prettier-ignore
  const [airportCountries, portCalls, placeVisits, lodgings, homeIatas, countryDays, threshold, roadtripStations, railEnds, busEnds, homeCountries, ferryEnds, overrides] = await Promise.all([
    loadAirportCountries(passportAirportCodes(flights)),
    prisma.cruiseStop.findMany({
      where: {
        cruise: { userId, ...countableCruiseWhere() },
        port: { isNot: null },
      },
      select: {
        arrivalTime: true,
        departureTime: true,
        date: true,
        port: { select: { country: true } },
      },
    }),
    readPlace
      ? prisma.place.findMany({
          where: { userId, visited: true, isoCountryCode: { not: null } },
          select: { countryVisitKind: true, category: true, isoCountryCode: true, visits: { select: { visitedAt: true, visitedAtUtc: true, visitedZone: true } } },
        })
      : [],
    /**
     * Lodging as evidence — spec §1.2, the clearest of the four bugs. A country
     * reached by car and slept in for a week did not appear in this passport at
     * all, while a four-hour port call did.
     *
     * `visited: false` is excluded because that is a house the user only noted
     * down, not one they went to — the same cut `shared/lodgingCounting.ts`
     * makes, and the reason a saved-places import does not silently become a
     * list of countries. The join is on `isoCountryCode`; the free-text
     * `country` column beside it holds "Deutschland", "Germany" and
     * "Schweiz/Suisse/Svizzera/Svizra" in one account and would double-count.
     *
     * The stays arrive unfiltered and WITH their status: which of them proves
     * anything is `lodgingEvidence`'s decision, and filtering here would leave a
     * house with NO stay — which counts, so a cancellation would prove a country.
     */
    prisma.lodging.findMany({
      where: { userId, visited: true, isoCountryCode: { not: null } },
      select: {
        isoCountryCode: true,
        countryVisitKind: true,
        // For the lodging stamp (forgejo#93): the town, and what each stay's
        // dates are good for — `resolveStayTiming` refuses to count nights
        // between two placeholders, and needs the precision to know.
        city: true,
        stays: {
          select: { status: true, checkIn: true, checkOut: true, stayZone: true, datePrecision: true, nights: true },
        },
      },
    }),
    loadHomeIatas(userId, homePeriods),
    /**
     * Measured presence — spec §8. The country-days a background sweep already
     * reduced from this account's location history, which is the only evidence
     * class that can raise a country nobody logged.
     *
     * A cheap table read by construction: §8.4 put the expensive part in the
     * nightly sweep precisely so this request does not do it. An account with
     * no Dawarich connection has no rows, gets an empty array, and reaches
     * exactly the code it did before.
     *
     * Every column the tier rule needs, and not one more — no coordinate has
     * ever been in this table, and `spanKm` is deliberately left behind: it is
     * evidence for a reader, not an input to the rule (see
     * `./trackEvidence.ts`).
     */
    readTrack
      ? prisma.countryDay.findMany({
          where: { userId },
          select: {
            date: true,
            countryCode: true,
            pointCount: true,
            airportPointCount: true,
            partialWindow: true,
            // Dawarich's and TravTrack's observations are listed apart (plan E6).
            source: true,
          },
        })
      : [],
    /**
     * Which tier the headline counts from — the user's own choice, else the
     * instance default (spec §3.2). Read HERE rather than inside
     * `buildPassport` so that function stays pure and testable against
     * hand-written rows, which is the split this whole file exists for.
     *
     * It changes the headline and nothing else: every country below is loaded,
     * folded and returned at every threshold.
     */
    countryThresholdFor(userId),
    // Stations of started roadtrips — the evidence the Stats overview already
    // counted and this passport did not. Same loader as the drill-down, so a
    // row and its page agree about which station proved a country.
    readRoadtrip ? loadRoadtripStations(userId, now) : [],
    // Station ends of completed train rides — counted by the overview, and
    // until 2.7 by nothing here.
    readRail ? loadRailEnds(userId) : [],
    readBus ? loadBusEnds(userId) : [],
    loadHomeCountries(userId, now.toISOString().slice(0, 10), homePeriods),
    readFerry ? loadFerryEnds(userId) : [],
    // The user's own verdicts (forgejo#308), applied below to the finished
    // fold — here, so no consumer of the passport can read it without them.
    listCountryOverrides(userId),
  ]);

  const trackRows = collapseCountryDays(countryDays).map((row) => ({
    date: row.date.toISOString().slice(0, 10),
    countryCode: row.countryCode,
    pointCount: row.pointCount,
    airportPointCount: row.airportPointCount,
    partialWindow: row.partialWindow,
    source: row.source,
  }));
  const extras: PassportExtras = {
    trips: await tripsRead,
    excludedCountries: new Set(
      overrides.filter((o) => o.verdict === "excluded").map((o) => o.countryCode.toUpperCase())
    ),
  };
  const build = (): ReturnType<typeof buildPassport> =>
    buildPassport(
      passportFlights,
      airportCountries,
      homeIatas,
      new Date(),
      portCalls.map((stop) => ({
        country: stop.port?.country ?? null,
        at: stop.arrivalTime ?? stop.date,
        // Only ever used to tell an overnight call from a day in port. A stop
        // with no departure time stays `visited`, which is what it can prove.
        until: stop.departureTime,
      })),
      // A place's visits, flattened: each visit that HAS HAPPENED is its own
      // evidence, and a place with none still proves the country through
      // `visited`.
      //
      // The filter is the point. Every visit used to be passed through, so
      // booking a visit for 2099 at a place already marked visited-but-undated
      // moved the country's first year to 2099, counted a day of presence in it
      // and cleared `hasUndatedEvidence` — while the place's own endpoint
      // correctly reported zero actual visits and one planned (AUD-085). A
      // place whose visits are ALL still ahead falls back to the undated branch,
      // because that is exactly what it was before the booking.
      placeVisits.flatMap((place) => {
        const happened = place.visits.filter((v) => classifyVisit(v, now) === "visited");
        return happened.length > 0
          ? happened.map((v) => ({
              isoCountryCode: place.isoCountryCode,
              countryVisitKind: place.countryVisitKind,
              category: place.category,
              at: placeVisitAt(v),
            }))
          : [
              {
                isoCountryCode: place.isoCountryCode,
                countryVisitKind: place.countryVisitKind,
                category: place.category,
                at: null,
              },
            ];
      }),
      lodgings,
      threshold,
      // The stored `date` is midnight UTC — the one clock a GPS fix carries — so
      // it is read back as a UTC day and never through a local calendar, which
      // would move a border crossing onto the neighbouring day.
      trackRows,
      roadtripStations,
      railEnds,
      profile.zone,
      busEnds,
      homeCountries,
      ferryEnds,
      year,
      extras
    );
  let automatic = build();
  // A track day no record confirms is classified on its own fixes (passport-weltbilanz):
  // an hour's dwell on the ground confirms the country, an overflight does not.
  const contacts = await loadGroundContacts(
    userId,
    year === undefined ? trackRows : trackRows.filter((r) => dayInYear(r.date, year)),
    new Set([...automatic.countries.map((c) => c.code), ...overrides.map((o) => o.countryCode.toUpperCase())]) // prettier-ignore
  );
  if (contacts.length > 0) {
    extras.groundContacts = contacts;
    automatic = build();
  }
  if (year === undefined) {
    return applyCountryOverrides(
      automatic,
      overrides,
      Number(localDay(now, profile.zone).slice(0, 4))
    );
  }
  // "New" under a year means new in that year, as in `buildPassport`.
  const inYear = new Set(automatic.countries.map((c) => c.code));
  return clampPassportToYear(
    applyCountryOverrides(automatic, scopeOverrides(overrides, year, inYear), year),
    year
  );
}
