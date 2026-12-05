import { now as clockNow } from "./time/clock";
import { rideEndsAt } from "./railClock";
import { legacyDayOf, startOfDayAt } from "./time/legacyValues";
import { startOfDayMs, type HomeSpan } from "./time/travelDay";
import { isValidZone } from "./time/zonedParts";

/**
 * The instant the DAY an anchor names begins in `zone` (ADR 0004 §6, rule 5): "has it begun / is
 * it past" is answered on the entry's OWN calendar, never the traveller's current zone and never
 * a client header. A day anchor is a UTC-midnight `Date`; no zone (or an unknown name) keeps the
 * anchor itself, the answer before the rule existed.
 */
export function dayBeginsIn(anchor: Date, zone: string | null | undefined): Date {
  if (!zone || !isValidZone(zone)) return anchor;
  return new Date(dayStartMemo(anchor.toISOString().slice(0, 10), zone));
}

/**
 * `startOfDayMs` scans a day in 15-minute steps (~0.25 ms); the stats read it once per stay and
 * answer, so /stats/passport and /stats/hero went from 0.2 s to 2 s on an account with a few
 * thousand stays. The answer is a pure function of (date, zone), so it is memoised — in a
 * bounded map (oldest entry out), because an unbounded one is a memory lever (security review).
 */
const DAY_START_MEMO_MAX = 20_000;
const dayStartMemoMap = new Map<string, number>();
function dayStartMemo(date: string, zone: string): number {
  const key = `${zone}|${date}`;
  const hit = dayStartMemoMap.get(key);
  if (hit !== undefined) return hit;
  const ms = startOfDayMs(date, zone);
  if (dayStartMemoMap.size >= DAY_START_MEMO_MAX) {
    const oldest = dayStartMemoMap.keys().next().value;
    if (oldest !== undefined) dayStartMemoMap.delete(oldest);
  }
  dayStartMemoMap.set(key, ms);
  return ms;
}

/**
 * Single source of truth for temporal status derivation (spec
 * 2026-07-17-status-from-dates). The stored status columns are a CACHE of
 * these functions: write paths call them, the hourly sweep converges drift.
 * Slack constants copy the retired one-way flips exactly
 * (zombie flip 6h/30h, past-cruise 48h).
 *
 * Hysteresis in the slack band: Derivers return the conservative default
 * ("scheduled") for the entire FLIGHT_ARRIVAL_SLACK_HOURS window (now-1h to now)
 * on WRITE paths — this is the safe value for incoming API data. However, the
 * sweep's flown→scheduled revert intentionally covers only STRICTLY FUTURE dates,
 * leaving the slack band untouched. This asymmetry is deliberate: inside the
 * band, a stored "flown" is legitimate (from user/parser-set values, script/seed
 * writes, or pre-existing data—never from applyPendingUpdate, which deliberately
 * never touches status; the only automated status writers are the legacy one-way
 * flips this sweep replaces, transitionZombieFlights and transitionPastCruises,
 * retired in a follow-up task, whose 6h/30h/48h cutoffs equal these slack
 * constants), and the sweep must not fight that deliberate data. The band acts as
 * a hysteresis zone, protecting intentional user/import data from repeated
 * reversions on the hourly tick.
 */
/**
 * How long after the SCHEDULED arrival a flight nobody is tracking stays
 * "scheduled". It was six hours (the retired zombie flip) until a tester saw a
 * flight still "geplant" two and a half hours after landing (2026-10-02). One
 * hour absorbs an ordinary delay; a longer one is the live checks' job, and a
 * flight they are following is held by FLIGHT_TRACKED_ARRIVAL_WINDOW_HOURS
 * instead. A known actual arrival needs no slack at all.
 */
export const FLIGHT_ARRIVAL_SLACK_HOURS = 1;
/**
 * The outer bound while the live checks still follow a flight that departed
 * but has not been seen arriving: polling continues until then, and the
 * status sweep flips whatever is left once it has passed.
 */
export const FLIGHT_TRACKED_ARRIVAL_WINDOW_HOURS = 6;
export const FLIGHT_DEPARTURE_SLACK_HOURS = 30;
export const CRUISE_SLACK_HOURS = 48;
export const FLIGHT_PASSTHROUGH = ["cancelled", "historical", "duplicated"] as const;
export const CRUISE_PASSTHROUGH = ["cancelled", "historical"] as const;
/** Lodging has no historical/duplicated concept — only a cancellation survives derivation. */
export const LODGING_PASSTHROUGH = ["cancelled"] as const;

const H = 60 * 60 * 1000;

export function deriveFlightStatus(input: {
  departureTime: Date | null;
  arrivalTime: Date | null;
  /** An observed touchdown (live data or typed). Decides on its own. */
  actualArrival?: Date | null;
  current: string;
  now?: Date;
}): string {
  const { departureTime, arrivalTime, current } = input;
  if ((FLIGHT_PASSTHROUGH as readonly string[]).includes(current)) return current;
  const nowMs = (input.now ?? clockNow()).getTime();
  if (input.actualArrival != null) {
    return nowMs >= input.actualArrival.getTime() ? "flown" : "scheduled";
  }
  if (arrivalTime != null) {
    return nowMs - arrivalTime.getTime() > FLIGHT_ARRIVAL_SLACK_HOURS * H ? "flown" : "scheduled";
  }
  if (departureTime != null) {
    return nowMs - departureTime.getTime() > FLIGHT_DEPARTURE_SLACK_HOURS * H
      ? "flown"
      : "scheduled";
  }
  return current;
}

/**
 * A cruise that has sailed is `completed` (#357). It used to be `flown` — the
 * flight vocabulary, reused because the column started life shared — and that
 * word reached the API, the Excel sheet and every client that showed the raw
 * value. Migration `20261010010000_cruise_status_completed` rewrote the stored
 * rows; `flown` is still ACCEPTED wherever a cruise status comes in (an old
 * Companion's outbox, an older Excel export, a filter link) and is read as
 * `completed`, but it is never written again.
 */
export const CRUISE_COMPLETED = "completed" as const;
/** The retired spelling of {@link CRUISE_COMPLETED}. Accepted on input only. */
export const CRUISE_LEGACY_COMPLETED = "flown" as const;

/** Reads a cruise status in today's vocabulary: `flown` becomes `completed`. */
export function normalizeCruiseStatus(status: string): string {
  return status === CRUISE_LEGACY_COMPLETED ? CRUISE_COMPLETED : status;
}

export function deriveCruiseStatus(input: {
  startDate: Date | null;
  endDate: Date | null;
  current: string;
  now?: Date;
}): string {
  const { startDate, endDate } = input;
  const current = normalizeCruiseStatus(input.current);
  if ((CRUISE_PASSTHROUGH as readonly string[]).includes(current)) return current;
  const nowMs = (input.now ?? clockNow()).getTime();
  const slack = CRUISE_SLACK_HOURS * H;
  if (startDate == null && endDate == null) return current;
  if (startDate != null && nowMs < startDate.getTime()) return "scheduled";
  if (endDate != null) {
    if (nowMs - endDate.getTime() > slack) return CRUISE_COMPLETED;
    // A known end date within slack only means "in_progress" if the start
    // date is also known (and, per the branch above, already past/now) —
    // a null start with a future/near end is a not-yet-started cruise, not
    // an ongoing one. Keeps this deriver in agreement with the sweep's
    // cruiseToInProgress, which requires startDate != null too.
    return startDate != null ? "in_progress" : "scheduled";
  }
  // start only: no in_progress without an end — completed once start+slack is past
  return startDate != null && nowMs - startDate.getTime() > slack ? CRUISE_COMPLETED : "scheduled";
}

/**
 * Lodging stays: the three-way split Alex asked for (Discord 2026-07-12) —
 * "Check-In und Check-Out vergangen = abgeschlossen, Check-In vergangen aber
 * Check-Out Zukunft = laufend, Check-In und Check-Out Zukunft = geplant".
 *
 * Deliberately NO slack band, unlike flights (1h/30h) and cruises (48h). Those
 * constants exist because an arrival/end time is an ESTIMATE that live data may
 * still revise, and because the retired one-way flips they replaced used those
 * cutoffs. A hotel check-out is a calendar fact the user typed; there is no
 * second source to disagree with it, and no legacy writer whose data this must
 * avoid fighting. This makes the deriver the same shape as `deriveTripStatus`,
 * which is also a plain date range and also carries no slack.
 *
 * Both dates are stored UTC-pinned at midnight, so "check-out today" resolves
 * to completed from 00:00 onward — which matches a morning check-out and is the
 * behaviour a same-day arrival/departure pair needs to avoid being stuck
 * "in progress" for a stay that is over.
 *
 * MIRRORED in `frontend/src/shared/statusDerivation.ts` (same convention as
 * shared/domains.ts) because the stay editor shows the user which status their
 * dates will produce. Change the rules here and there together.
 */
export function deriveLodgingStatus(input: {
  checkIn: Date | null;
  checkOut: Date | null;
  current: string;
  now?: Date;
  /** The stay's own zone (else the profile zone): where its days begin. */
  zone?: string | null;
}): string {
  const { current } = input;
  const checkIn = input.checkIn && dayBeginsIn(input.checkIn, input.zone);
  const checkOut = input.checkOut && dayBeginsIn(input.checkOut, input.zone);
  if ((LODGING_PASSTHROUGH as readonly string[]).includes(current)) return current;
  if (checkIn == null && checkOut == null) return current;
  const nowMs = (input.now ?? clockNow()).getTime();
  // A one-ended stay still has a defensible position on the timeline: treat the
  // missing end as the known start and vice versa, exactly as deriveTripStatus
  // does, rather than falling back to the stored value and leaving a dated row
  // permanently unconverged.
  const start = checkIn ?? checkOut!;
  const end = checkOut ?? checkIn!;
  if (nowMs < start.getTime()) return "scheduled";
  if (nowMs >= end.getTime()) return "completed";
  return "in_progress";
}

/** Rail shares lodging's vocabulary; only a cancellation survives derivation. */
export const RAIL_PASSTHROUGH = ["cancelled"] as const;

/**
 * Rail journeys (spec 2026-09-25-rail-domain): scheduled until the train
 * leaves, in_progress while it runs, completed once it has arrived. No slack
 * band — no legacy writer ever set this column, so there is no deliberate data
 * to protect. An unknown arrival is treated as the departure, the same
 * one-ended rule `deriveLodgingStatus` uses.
 */
export function deriveRailStatus(input: {
  departureTime: Date;
  arrivalTime: Date | null;
  current: string;
  now?: Date;
  /**
   * When the ride is over, if not its last instant: a clockless (date-only)
   * end is over when its DAY is (`rideEndsAt` in `shared/railClock.ts`,
   * forgejo#132 item 17), not at the midnight that day is stored as.
   */
  endsAt?: Date;
}): string {
  const { departureTime, arrivalTime, current } = input;
  if ((RAIL_PASSTHROUGH as readonly string[]).includes(current)) return current;
  const nowMs = (input.now ?? clockNow()).getTime();
  const end = input.endsAt ?? arrivalTime ?? departureTime;
  if (nowMs < departureTime.getTime()) return "scheduled";
  if (nowMs >= end.getTime()) return "completed";
  return "in_progress";
}

/** Rentals share rail's vocabulary; only a cancellation survives derivation. */
export const RENTAL_PASSTHROUGH = ["cancelled"] as const;

/**
 * Car rentals (spec 2026-10-01-rental-domain-design): scheduled until the
 * pickup, in_progress while the car is out, completed once it is returned —
 * rail's rule over the two booked instants. The booked return, not an actual
 * one: an actual return is known only from an invoice, and a rental with no
 * invoice is still over once its booked return has passed.
 *
 * A DAY-ONLY return is stored at its day's start but is over only when its
 * day is (rail's `rideEndsAt`, forgejo#132): a same-day rental with a
 * day-only return is `in_progress` from the pickup, not `completed` at it
 * (re-review, fix round 3).
 */
export function deriveRentalStatus(input: {
  pickupTime: Date;
  returnTime: Date;
  current: string;
  now?: Date;
  returnPrecision?: string | null;
  returnTimezone?: string | null;
}): string {
  return deriveRailStatus({
    departureTime: input.pickupTime,
    arrivalTime: input.returnTime,
    current: input.current,
    now: input.now,
    endsAt: rideEndsAt({
      departureTime: input.pickupTime,
      arrivalTime: input.returnTime,
      depTimezone: null,
      arrTimezone: input.returnTimezone ?? null,
      depPrecision: null,
      arrPrecision: input.returnPrecision ?? null,
    }),
  });
}

/**
 * Bus rides (spec 2026-10-07-bus-domain-design §4) share rail's vocabulary and
 * rail's rule to the letter — the two ends carry the same column names, so this
 * is the same function under the domain's own name, kept so a caller says
 * which domain it is deriving and a later divergence has a place to go.
 */
export const deriveBusStatus = deriveRailStatus;

/**
 * Extract a trip's date bounds from its linked flights + cruises — the
 * earliest segment start and the latest segment end. Shared by the sweep
 * (statusSweep.ts) and the per-trip recompute service (tripStatusService.ts)
 * so the two write paths can never drift on how bounds are computed.
 * A flight/cruise missing its end date falls back to its start date (a
 * single-ended segment still contributes a point-in-time bound).
 */
export function tripDateBounds(
  flights: Array<{ departureTime: Date | null; arrivalTime: Date | null }>,
  cruises: Array<{ startDate: Date | null; endDate: Date | null }>
): { earliestStart: Date | null; latestEnd: Date | null } {
  const starts = [
    ...flights.map((f) => f.departureTime),
    ...cruises.map((c) => c.startDate),
  ].filter((d): d is Date => d != null);
  const ends = [
    ...flights.map((f) => f.arrivalTime ?? f.departureTime),
    ...cruises.map((c) => c.endDate ?? c.startDate),
  ].filter((d): d is Date => d != null);
  return {
    earliestStart: starts.length ? new Date(Math.min(...starts.map((d) => d.getTime()))) : null,
    latestEnd: ends.length ? new Date(Math.max(...ends.map((d) => d.getTime()))) : null,
  };
}

/**
 * The home zone in force when `day` begins (ADR 0004 §6): the newest span whose zone's own start
 * of that day is not before the span took effect. A span starting between two candidate starts
 * (a zone change at 04:00Z across a day that begins at 08:00Z in the old zone and 10:00Z the day
 * before in the new one) cannot be settled by reading the zone once, so each span is tried.
 */
function homeZoneFor(day: string, spans: HomeSpan[] | undefined, fallback: string): string {
  if (!spans || spans.length === 0) return fallback;
  for (let i = spans.length - 1; i >= 0; i--) {
    const from = spans[i].fromAt == null ? -Infinity : Date.parse(spans[i].fromAt!);
    if (startOfDayAt(day, spans[i].zone).getTime() >= from) return spans[i].zone;
  }
  return spans[0].zone;
}

/**
 * The instant the day a UTC-midnight anchor names begins (ADR 0004 §6, rule 5): in the zone of
 * the entry that names it, else in the home zone in force on that day. Shared by
 * `tripStatusBounds` and the hourly sweep of cruises so the two cannot disagree.
 */
export function dayBeginsAt(
  anchor: Date | null,
  entryZone: string | null | undefined,
  homeSpans: HomeSpan[] | undefined,
  homeZone: string
): Date | null {
  if (!anchor) return null;
  const day = legacyDayOf(anchor).day;
  if (entryZone && isValidZone(entryZone)) return startOfDayAt(day, entryZone);
  return startOfDayAt(day, homeZoneFor(day, homeSpans, homeZone));
}

/**
 * The span a trip's STATUS should be derived from.
 *
 * `tripDateBounds` answers "when did this trip's segments happen", which is the
 * right question while filling a trip's dates in and the wrong one for its
 * status. A trip with no flight and no cruise had no bounds at all, so
 * derivation returned null and the stored status simply stayed — a manual trip
 * dated January 2020 and then moved to January 2030 kept saying `completed`,
 * through the edit, through an explicit recompute and through the nightly
 * sweep (audit finding AUD-024).
 *
 * The rule, stated once so the three callers cannot each invent one:
 *
 *  1. **What the trip HOLDS wins.** Flights, cruises, train rides, hotel
 *     stays and roadtrips are the record of what happened, and their span is
 *     the trip's span. A ride counts from its departure to its arrival (or
 *     departure, when the arrival is unknown), exactly as a flight does (owner
 *     decision 6 of the rail spec, 2026-09-25).
 *  2. **Otherwise the trip's OWN dates.** A trip with nothing dated on it has
 *     only what the user typed, and that is a complete answer, not a missing
 *     one.
 *
 * The two are never mixed. The own dates are a PLAN and the segments are the
 * record; unioning them would let a stale plan widen a real journey, which is
 * the confusion this ordering exists to avoid.
 *
 * **Days begin in the zone of the entry that names them** (ADR 0004 §6, rule 5;
 * ADR 0002 D4 before it). Flights and rides are instants; stays, cruises,
 * stations and the trip's own dates are DAYS, stored as UTC-midnight anchors.
 * A day anchor is read as the instant that day begins in the entry's own zone
 * — a stay's `stayZone`, a cruise's port, the trip's `start_zone` — else in the
 * profile (home) zone. A Puerto Rico stay has not begun at 03:30Z on its
 * first day, although a Berlin profile's calendar says it has. The traveller's
 * CURRENT zone never enters here, and neither does a client header: the stored
 * status and the sweep must be the same on every device.
 */
export function tripStatusBounds(input: {
  flights: Array<{ departureTime: Date | null; arrivalTime: Date | null }>;
  cruises: Array<{
    startDate: Date | null;
    endDate: Date | null;
    /** The zones of the first and last port of call, where known. */
    startZone?: string | null;
    endZone?: string | null;
  }>;
  /** Hotel stays are dated travel too, and a hotel-only trip has nothing else. */
  lodgingStays?: Array<{ checkIn: Date | null; checkOut: Date | null; zone?: string | null }>;
  /** A roadtrip is dated by its stations; a roadtrip-only trip has nothing else. */
  roadtrips?: Array<{ stops: Array<{ startDate: Date | null; endDate: Date | null }> }>;
  /** Train rides (spec 2026-09-25-rail-domain) — dated travel like a flight. */
  railJourneys?: Array<{ departureTime: Date; arrivalTime: Date | null }>;
  /** Car rentals (spec 2026-10-01-rental-domain-design §7.1) — pickup to return, like a ride. */
  rentals?: Array<{ pickupTime: Date; returnTime: Date }>;
  ownStartDate: Date | null;
  ownEndDate: Date | null;
  /** The zones the trip's own first and last day were typed in (`trips.start_zone/end_zone`). */
  ownStartZone?: string | null;
  ownEndZone?: string | null;
  /** The profile (home) zone — where a day anchor begins when its entry names no zone of its own. */
  zone: string;
  /**
   * The dated home zones (`home_zone_spans`). When given they decide the fallback zone: the one
   * in force at the instant the day begins, so a profile change after the fact never moves an
   * old entry's status. Absent, `zone` answers for every day.
   */
  homeSpans?: HomeSpan[];
}): { earliestStart: Date | null; latestEnd: Date | null } {
  // Rule 5 (ADR 0004 §6): a day begins in the zone of the ENTRY that names it, else in the home
  // zone in force on that day. Never the traveller's current zone, never a client header.
  const begins = (anchor: Date | null, entryZone?: string | null): Date | null =>
    dayBeginsAt(anchor, entryZone, input.homeSpans, input.zone);
  const days = (span: {
    startDate: Date | null;
    endDate: Date | null;
    startZone?: string | null;
    endZone?: string | null;
  }) => ({
    startDate: begins(span.startDate, span.startZone),
    endDate: begins(span.endDate, span.endZone),
  });
  const stays = (input.lodgingStays ?? []).map((s) =>
    days({
      startDate: s.checkIn,
      endDate: s.checkOut,
      startZone: s.zone,
      endZone: s.zone,
    })
  );
  const stations = (input.roadtrips ?? []).flatMap((r) => r.stops).map(days);
  const cruises = input.cruises.map(days);
  const held = tripDateBounds(
    [
      ...input.flights,
      ...(input.railJourneys ?? []),
      ...(input.rentals ?? []).map((r) => ({
        departureTime: r.pickupTime,
        arrivalTime: r.returnTime,
      })),
    ],
    [...cruises, ...stays, ...stations]
  );
  if (held.earliestStart != null || held.latestEnd != null) return held;

  return {
    earliestStart: begins(input.ownStartDate, input.ownStartZone),
    latestEnd: begins(input.ownEndDate, input.ownEndZone),
  };
}

export function deriveTripStatus(input: {
  earliestStart: Date | null;
  latestEnd: Date | null;
  now?: Date;
}): "planned" | "in_progress" | "completed" | null {
  const { earliestStart, latestEnd } = input;
  if (earliestStart == null && latestEnd == null) return null;
  const nowMs = (input.now ?? clockNow()).getTime();
  const start = earliestStart ?? latestEnd!;
  const end = latestEnd ?? earliestStart!;
  if (nowMs < start.getTime()) return "planned";
  if (nowMs > end.getTime()) return "completed";
  return "in_progress";
}
