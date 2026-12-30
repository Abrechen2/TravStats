import { calculateDistance } from "../geo";
import { departureClockOf } from "./departureClock";
import type { FlightData, BusinessStats } from "./types";
import {
  addFlightDuration,
  averageDurationMinutes,
  emptyDurationTotals,
  flightDurationOf,
  measureFlightMinutes,
} from "../../shared/flightDuration";
import { hasEvidentClocks } from "../flightDurationColumn";
import { isCountableFlight } from "../../shared/flightCounting";
import { packageEntryShare } from "../../shared/packageBooking";

/**
 * A flight sold inside a package, rewritten as a flight with its own price:
 * its share of the split, or no price at all (forgejo#430). Done once here so
 * the cost-per-km and cost-per-hour loops below keep a single rule and never
 * see a package's whole price as one flight's.
 */
function packageShareOf(f: FlightData) {
  const booking = f.booking;
  if (!booking) return null;
  return packageEntryShare(
    {
      price: booking.price ?? null,
      currency: booking.currency ?? null,
      priceBase: booking.priceBase ?? null,
      fxBaseCurrency: booking.fxBaseCurrency ?? null,
      priceSplit: booking.priceSplit,
      _count: booking._count,
    },
    "flight",
    f.id
  );
}

function withPackageShare(f: FlightData): FlightData {
  const pkg = packageShareOf(f);
  if (!pkg) return f;
  return {
    ...f,
    bookingId: null,
    booking: null,
    price: pkg.amount,
    taxes: null,
    fees: null,
    currency: pkg.currency,
    priceBase: pkg.amountBase,
    fxBaseCurrency: pkg.snapshotCurrency,
  };
}

/**
 * Calculate business/informative statistics.
 *
 * Selective filtering — historical flights have unreliable times so we split
 * the input set:
 *   - `flownFlights`     : `flown` only with both times set. Used for
 *                          duration-dependent metrics: avgFlightDuration and
 *                          costPerHour.
 *   - `countableFlights` : `flown` + `historical`. Used for everything that
 *                          is time-insensitive: costPerKm (distance based),
 *                          seatClassDistribution, mostCommonCategory,
 *                          airportDiversity, busiestMonth (year+month is
 *                          reliable enough), totalDistance, totalCost,
 *                          categoryDistribution.
 */
export function calculateBusinessStats(
  inputFlights: FlightData[],
  baseCurrency: string
): BusinessStats {
  const flights = inputFlights.map(withPackageShare);
  // Counted flights left out of every cost figure because they sit in an
  // unsplit package — said beside the rates, never silently dropped.
  const packagedFlights = inputFlights.filter(
    (f) => isCountableFlight(f) && packageShareOf(f)?.amount === null
  ).length;
  // Time-sensitive subset — both times must be present.
  const flownFlights = flights.filter(
    (f): f is typeof f & { departureTime: Date; arrivalTime: Date } =>
      f.status === "flown" && f.departureTime !== null && f.arrivalTime !== null
  );

  // Time-insensitive subset — flown + historical contribute to distance,
  // cost, category, and airport coverage.
  const countableFlights = flights.filter(isCountableFlight);

  // Cost per kilometer — only consider flights that have a cost entry so the denominator
  // (distance) is not inflated by cost-free flights.
  /**
   * The cost of one flight IN THE BASE CURRENCY, or null when no honest
   * conversion exists (#267). Everything below turns cost into a RATE — per
   * kilometre, per hour — and a rate built from mixed currencies is worse than
   * a mixed sum: it looks like a unit price. An amount without a usable
   * snapshot is therefore left out of both the numerator AND its denominator,
   * rather than silently counted as if it were euros.
   */
  const baseCost = (f: FlightData): number | null => {
    const usesBooking = Boolean(f.booking?.price);
    const own = usesBooking
      ? (f.booking?.price ?? 0)
      : (f.price ?? 0) + (f.taxes ?? 0) + (f.fees ?? 0);
    const ownCurrency = usesBooking ? f.booking?.currency : f.currency;
    // Already in the base currency: no conversion needed, and no snapshot
    // required either — which is what keeps every pre-#267 row counting.
    if (ownCurrency === baseCurrency) return own;
    const snapshot = usesBooking ? f.booking?.priceBase : f.priceBase;
    const snapshotCurrency = usesBooking ? f.booking?.fxBaseCurrency : f.fxBaseCurrency;
    if (snapshot == null || snapshotCurrency !== baseCurrency) return null;
    return snapshot;
  };

  // Deduplicate costs: if flights share a booking, count the booking price once.
  let totalDistance = 0;
  let totalCost = 0;
  // Null, not 0, when no flight contributed (forgejo#83) — same rule as
  // dedupedCost.ts, which this loop knowingly duplicates.
  let anyCost = false;
  let totalDistanceWithCost = 0;

  const seenBookingIds = new Set<string>();
  // Bookings whose amount actually reached `totalCost`. Distinct from
  // `seenBookingIds` on purpose: a booking priced in a currency with no usable
  // rate is SEEN — so its siblings do not double-count it — but nothing of it
  // was counted, so none of its kilometres belong in the denominator either.
  // Treating "seen" as "counted" put a 500 USD booking's whole distance under a
  // 100 EUR numerator and reported the trip at a tenth of its real cost per
  // kilometre (audit finding AUD-023).
  const countedBookingIds = new Set<string>();

  for (const f of countableFlights) {
    const hasCoordsForDistance =
      f.depLat != null && f.depLon != null && f.arrLat != null && f.arrLon != null;
    const dist = hasCoordsForDistance
      ? calculateDistance(f.depLat!, f.depLon!, f.arrLat!, f.arrLon!)
      : 0;

    if (hasCoordsForDistance) {
      totalDistance += dist;
    }

    const converted = baseCost(f);
    let flightCost = 0;
    if (f.bookingId && f.booking?.price) {
      // Use booking price — count only once per booking
      if (!seenBookingIds.has(f.bookingId)) {
        seenBookingIds.add(f.bookingId);
        if (converted != null && converted > 0) {
          countedBookingIds.add(f.bookingId);
          flightCost = converted;
        }
      }
    } else {
      // No booking — use per-flight price (legacy)
      flightCost = converted ?? 0;
    }

    if (flightCost > 0) {
      totalCost += flightCost;
      anyCost = true;
    }

    // Count distance only where a cost was actually attributed. The old test
    // read `f.booking.price > 0` — the RAW amount, which is positive even when
    // no rate could convert it — so an unconvertible booking added distance to
    // a total it contributed nothing to.
    const hasCostAttribution =
      flightCost > 0 || (f.bookingId != null && countedBookingIds.has(f.bookingId));
    if (hasCostAttribution && hasCoordsForDistance) {
      totalDistanceWithCost += dist;
    }
  }

  const costPerKm =
    totalDistanceWithCost > 0 && totalCost > 0
      ? Math.round((totalCost / totalDistanceWithCost) * 100) / 100
      : // Abstention: a rate over no priced kilometre is unknown, not 0 (forgejo#256).
        null;

  // Cost per flight hour — only include hours for flights that have a cost entry.
  // Flown-only, and the hours come from the shared rule: a DATE_ONLY row's
  // placeholder clocks are not measured (forgejo#76), it contributes the same
  // coordinate estimate the overview shows for it.
  let totalCostForHours = 0;
  let totalFlightHoursWithCost = 0;

  const seenBookingIdsHours = new Set<string>();
  /** Same distinction as `countedBookingIds`, for the hours denominator. */
  const countedBookingIdsHours = new Set<string>();

  for (const f of flownFlights) {
    const hours = (flightDurationOf(f)?.minutes ?? 0) / 60;
    if (hours > 0) {
      const convertedHours = baseCost(f);
      let flightCost = 0;
      if (f.bookingId && f.booking?.price) {
        if (!seenBookingIdsHours.has(f.bookingId)) {
          seenBookingIdsHours.add(f.bookingId);
          if (convertedHours != null && convertedHours > 0) {
            countedBookingIdsHours.add(f.bookingId);
            flightCost = convertedHours;
          }
        }
      } else {
        flightCost = convertedHours ?? 0;
      }

      if (flightCost > 0) {
        totalCostForHours += flightCost;
        totalFlightHoursWithCost += hours;
      } else if (f.bookingId != null && countedBookingIdsHours.has(f.bookingId)) {
        // Another leg of a booking whose cost WAS counted — its hours belong in
        // the denominator, its cost does not (that would double-count).
        totalFlightHoursWithCost += hours;
      }
    }
  }

  const costPerHour =
    totalFlightHoursWithCost > 0 && totalCostForHours > 0
      ? Math.round((totalCostForHours / totalFlightHoursWithCost) * 100) / 100
      : null;

  // Seat class distribution (time-insensitive).
  const seatClassCounts: Record<string, number> = {};
  countableFlights.forEach((f) => {
    const seatClass = f.seatClass || "unknown";
    seatClassCounts[seatClass] = (seatClassCounts[seatClass] || 0) + 1;
  });

  const seatClassDistribution: Record<string, number> = {};
  Object.entries(seatClassCounts).forEach(([seatClass, count]) => {
    seatClassDistribution[seatClass] =
      countableFlights.length > 0 ? Math.round((count / countableFlights.length) * 100) : 0;
  });

  // Category distribution (time-insensitive).
  const categoryCounts: Record<string, number> = {};
  countableFlights.forEach((f) => {
    const category = f.category || "unassigned";
    categoryCounts[category] = (categoryCounts[category] || 0) + 1;
  });

  const mostCommonCategory =
    Object.entries(categoryCounts).sort(([, a], [, b]) => b - a)[0]?.[0] || null;

  // Airport diversity — prefer IATA, fall back to ICAO; one code per physical airport.
  // Time-insensitive.
  const uniqueAirports = new Set<string>();
  countableFlights.forEach((f) => {
    const dep = f.depIata || f.depIcao;
    if (dep) uniqueAirports.add(dep);
    const arr = f.arrIata || f.arrIcao;
    if (arr) uniqueAirports.add(arr);
  });

  // Average flight duration (#268). This used to run on `flownFlights` — flown
  // only, both times present — while `/stats/summary` divided by every flight it
  // had. Two numbers, two denominators, the SAME German label, both on screen at
  // once. Both now use the shared rule over the same set: measured where there
  // are clocks, estimated from the coordinates where there are not, divided by
  // what actually contributed.
  //
  // `costPerHour` above deliberately stays on the measured subset: a cost and
  // the hours it is divided by must come from the same flights, and an
  // estimated hour under a real price would invent a rate.
  let durationTotals = emptyDurationTotals();
  for (const f of countableFlights) {
    // A `historical` row's clocks are NOT evidence. They are routinely
    // placeholders — "1989-03-15 12:00 → 20:00" for a flight nobody timed —
    // and measuring them invents an 8-hour flight out of a guess someone typed
    // once. That is the rule the flown-only subset was protecting (#106A), and
    // it still holds. What changed is that such a row now contributes a
    // COORDINATE estimate, counted and labelled as one, instead of contributing
    // nothing at all while the overview card on the same screen estimated it.
    const measuredMinutes = hasEvidentClocks(f) ? measureFlightMinutes(f) : null;
    durationTotals = addFlightDuration(durationTotals, {
      measuredMinutes,
      depLat: f.depLat,
      depLon: f.depLon,
      arrLat: f.arrLat,
      arrLon: f.arrLon,
    });
  }
  const avgMinutes = averageDurationMinutes(durationTotals);
  // No flight with a duration or coordinates: unknown, not "0 h" (forgejo#256).
  const avgFlightDuration = avgMinutes === null ? null : Math.round((avgMinutes / 60) * 10) / 10;

  // Seasonal analysis — month is reliable for historical flights when the
  // user knows the month (e.g. "March 1989"); UNKNOWN-year-only entries
  // default month to January which slightly biases the count toward winter,
  // but the absolute number of such entries is expected to be tiny.
  const flightsByMonth: Record<number, number> = {};
  countableFlights.forEach((f) => {
    const clock = departureClockOf(f);
    if (!clock) return;
    flightsByMonth[clock.month] = (flightsByMonth[clock.month] || 0) + 1;
  });

  const busiestMonth = Object.entries(flightsByMonth).sort(([, a], [, b]) => b - a)[0];

  const monthNames = [
    "Jan",
    "Feb",
    "Mar",
    "Apr",
    "May",
    "Jun",
    "Jul",
    "Aug",
    "Sep",
    "Oct",
    "Nov",
    "Dec",
  ];

  return {
    costPerKm,
    costPerHour,
    totalCost: anyCost ? Math.round(totalCost * 100) / 100 : null,
    packagedFlights,
    totalDistance: Math.round(totalDistance),
    seatClassDistribution,
    mostCommonCategory,
    airportDiversity: uniqueAirports.size,
    avgFlightDuration,
    busiestMonth: busiestMonth ? monthNames[parseInt(busiestMonth[0])] : null,
    busiestMonthFlights: busiestMonth ? busiestMonth[1] : 0,
    categoryDistribution: categoryCounts,
  };
}
