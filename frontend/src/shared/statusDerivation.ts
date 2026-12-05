// "Now" from the injectable clock (ADR 0002 D6) — the backend mirror reads `new Date()`; same instant, pinnable here.
import { isValidZone, now as clockNow } from "./time";
import { startOfDayMs } from "./time/travelDay";

/**
 * The instant the DAY an anchor names begins in `zone` (ADR 0004 §6, rule 5): "has it begun / is
 * it past" is answered on the entry's OWN calendar, never the traveller's current zone and never
 * a client header. A day anchor is a UTC-midnight `Date`; no zone (or an unknown name) keeps the
 * anchor itself, the answer before the rule existed.
 */
export function dayBeginsIn(anchor: Date, zone: string | null | undefined): Date {
  if (!zone || !isValidZone(zone)) return anchor;
  return new Date(startOfDayMs(anchor.toISOString().slice(0, 10), zone));
}

/**
 * Frontend MIRROR of the lodging half of `backend/src/shared/statusDerivation.ts`,
 * following the same backend/frontend mirror convention as `shared/domains.ts`.
 *
 * Lodging keeps a "cancelled" checkbox and shows the reader what the dates imply
 * for the other three states — the case where the client has to compute the same
 * answer the server will store.
 *
 * The FLIGHT deriver joined it when `duplicated` stopped being a travel state on
 * screen. A duplicate is a data-quality mark, not a place on the journey, so the
 * row shows what the DATES say ("geflogen", "geplant") and carries the duplicate
 * as a separate grey tag. Computing that here rather than in the cell keeps the
 * two sides of the mirror answerable by the same truth table.
 *
 * The CRUISE deriver joined for the import preview (forgejo#168): it showed
 * the parser's "scheduled" beside a cruise that ended last year, and the list
 * said "Abgeschlossen" the moment it was saved.
 *
 * The rules MUST stay identical to the backend. Both sides are covered by tests
 * asserting the same truth table; change one without the other and those
 * disagree, which is the point of having them.
 */

/** Only a cancellation survives derivation — lodging has no historical/duplicated. */
export const LODGING_PASSTHROUGH = ["cancelled"] as const;

/** Statuses the backend deriver never overwrites. Mirrors FLIGHT_PASSTHROUGH. */
export const FLIGHT_PASSTHROUGH = ["cancelled", "historical", "duplicated"] as const;

/** Slack bands, copied from the backend constants of the same name. */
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

/** Statuses the backend cruise deriver never overwrites. Mirrors CRUISE_PASSTHROUGH. */
export const CRUISE_PASSTHROUGH = ["cancelled", "historical"] as const;
export const CRUISE_SLACK_HOURS = 48;

const HOUR_MS = 60 * 60 * 1000;

/**
 * What the dates say a flight is. Identical rules to the backend deriver.
 *
 * `passthrough: false` asks the question the display needs for a duplicate:
 * "ignore the stored marker, where is this flight in time?" — the backend never
 * needs that, because it is storing the marker rather than drawing it.
 */
export function deriveFlightStatus(input: {
  departureTime: Date | null;
  arrivalTime: Date | null;
  /** An observed touchdown (live data or typed). Decides on its own. */
  actualArrival?: Date | null;
  current: string;
  now?: Date;
  passthrough?: boolean;
}): string {
  const { departureTime, arrivalTime, current, passthrough = true } = input;
  if (passthrough && (FLIGHT_PASSTHROUGH as readonly string[]).includes(current)) return current;
  const nowMs = (input.now ?? clockNow()).getTime();
  if (input.actualArrival != null) {
    return nowMs >= input.actualArrival.getTime() ? "flown" : "scheduled";
  }
  if (arrivalTime != null) {
    return nowMs - arrivalTime.getTime() > FLIGHT_ARRIVAL_SLACK_HOURS * HOUR_MS
      ? "flown"
      : "scheduled";
  }
  if (departureTime != null) {
    return nowMs - departureTime.getTime() > FLIGHT_DEPARTURE_SLACK_HOURS * HOUR_MS
      ? "flown"
      : "scheduled";
  }
  return current;
}

/**
 * "Check-In und Check-Out vergangen = abgeschlossen, Check-In vergangen aber
 * Check-Out Zukunft = laufend, Check-In und Check-Out Zukunft = geplant"
 * (Alex, Discord 2026-07-12).
 *
 * No slack band, unlike flights (1h/30h) and cruises (48h): a check-out is a
 * calendar fact the user typed, not a revisable estimate.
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
  const start = checkIn ?? checkOut!;
  const end = checkOut ?? checkIn!;
  if (nowMs < start.getTime()) return "scheduled";
  if (nowMs >= end.getTime()) return "completed";
  return "in_progress";
}

/** A sailed cruise (#357). Mirrors the backend constant of the same name. */
export const CRUISE_COMPLETED = "completed" as const;
/** The retired flight-vocabulary spelling, accepted on input only. */
export const CRUISE_LEGACY_COMPLETED = "flown" as const;

/** Reads a cruise status in today's vocabulary: `flown` becomes `completed`. */
export function normalizeCruiseStatus(status: string): string {
  return status === CRUISE_LEGACY_COMPLETED ? CRUISE_COMPLETED : status;
}

/** What the dates say a cruise is. Identical rules to the backend deriver. */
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
  const slack = CRUISE_SLACK_HOURS * HOUR_MS;
  if (startDate == null && endDate == null) return current;
  if (startDate != null && nowMs < startDate.getTime()) return "scheduled";
  if (endDate != null) {
    if (nowMs - endDate.getTime() > slack) return CRUISE_COMPLETED;
    // A null start with a near end is a not-yet-started cruise, not an ongoing one.
    return startDate != null ? "in_progress" : "scheduled";
  }
  // Start only: no in_progress without an end — completed once start+slack is past.
  return startDate != null && nowMs - startDate.getTime() > slack ? CRUISE_COMPLETED : "scheduled";
}
