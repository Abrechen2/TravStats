/**
 * Single source of truth for "does this count?" in every lodging statistic.
 *
 * Owner rule (2026-08-15): a stay counts as a visit only once its check-out is
 * past. Until then it is *planned* — never part of an actual figure. A
 * cancelled stay counts nowhere, and a house that is merely noted down
 * (`Lodging.visited === false`, what a saved-places import produces) is not a
 * visit at all.
 *
 * Why this delegates to `deriveLodgingStatus` rather than reading
 * `LodgingStay.status`: that column is a CACHE converged by an hourly sweep
 * (see shared/statusDerivation.ts). A stay booked for 2024 and never touched
 * again still says "scheduled" between sweeps, and on a fresh import it may say
 * whatever the source said. Deriving from the dates makes the answer
 * independent of when the sweep last ran, while the passthrough inside the
 * deriver keeps "cancelled" authoritative — that one IS a user statement, not
 * an inference from the calendar.
 *
 * MIRRORED in `frontend/src/shared/lodgingCounting.ts` (same convention as
 * shared/domains.ts and shared/statusDerivation.ts). Change both together.
 */
import { deriveLodgingStatus } from "./statusDerivation";

/**
 * Which bucket a stay or a house belongs to.
 *
 * - `visited`  — happened, feeds every actual figure
 * - `planned`  — lies in the future, feeds forward-looking figures only
 * - `excluded` — cancelled, or a house the user only bookmarked
 */
export type LodgingCountState = "visited" | "planned" | "excluded";

export interface CountableStay {
  status: string;
  checkIn: Date | null;
  checkOut: Date | null;
  /**
   * Optional, and only consulted where a caller needs to name DAYS rather than
   * count stays: a MONTH or YEAR stay stores placeholder dates spanning the
   * whole period, so walking them invents days nobody recorded (AUD-083).
   * Absent means "assume DAY", which is what every caller did before.
   */
  datePrecision?: string | null;
  /**
   * The zone the stay's days begin in (ADR 0004 §6): its own `stayZone`, else the caller's profile
   * zone. Absent keeps the day anchor itself, as before the rule.
   */
  stayZone?: string | null;
  /** Explicit night count, paired with `datePrecision` by `lodgingTiming`. */
  nights?: number | null;
}

export interface CountableLodging {
  visited: boolean;
}

/**
 * An in-progress stay counts as `planned`, not `visited` — the rule is "until
 * the check-out is past", and a stay the user is sitting in right now has not
 * reached it. Nights already slept are therefore not yet in the totals; they
 * arrive the morning the stay ends. Counting a partial stay would mean the
 * figure changes every day on its own, which no other domain does.
 *
 * A stay with NO dates falls back to its stored status, because
 * `deriveLodgingStatus` has nothing to derive from — and that is the right
 * answer, not a gap: an undated stay is one the user is recording after the
 * fact, so the stored "completed" is a statement rather than a stale cache.
 * The default on the column is "completed" for exactly that reason.
 */
export function classifyStay(stay: CountableStay, now?: Date): LodgingCountState {
  const derived = deriveLodgingStatus({
    checkIn: stay.checkIn,
    checkOut: stay.checkOut,
    current: stay.status,
    now,
    zone: stay.stayZone,
  });
  if (derived === "cancelled") return "excluded";
  if (derived === "completed") return "visited";
  // "scheduled" and "in_progress" alike — not over yet.
  return "planned";
}

/**
 * A house is visited when the user says they have been there AND that claim is
 * backed by a stay that is over.
 *
 * The one exception is a house with NO stays at all: `visited === true` is then
 * the user's own assertion with nothing to check it against, and an earlier
 * owner decision (see routes/stats.ts) is that a hotel entered by hand without
 * a stay still counts. So it counts — the alternative would silently drop rows
 * a user deliberately added.
 *
 * A house whose only stays lie ahead is `planned`, however `visited` reads: the
 * flag defaults to `true` for everything parsed from a booking, including a
 * booking for next month, so the flag alone cannot tell "have been" from "will
 * be". The dates can.
 *
 * A house whose stays were ALL CANCELLED is `excluded` — owner's decision,
 * 2026-09-02. That case and the stay-less case arrive here looking identical:
 * neither list holds anything to count. They state opposite things. An ABSENT
 * stay is a forgotten date — somebody took the trouble to enter the house, so
 * they were there. A CANCELLED stay is the record saying the visit did not
 * happen, and letting it fall through to the last line meant that CANCELLING a
 * booking proved a visit. So the two are separated by whether any stay exists at
 * all, not by what the states say.
 *
 * This is the alignment with `shared/countryEvidence.ts`, whose `lodgingEvidence`
 * already refused an all-cancelled house as evidence for a country and recorded
 * the disagreement as a question for this module. It is answered here now, and
 * a cancelled stay reads as no visit everywhere.
 */
export function classifyLodging(
  lodging: CountableLodging,
  stayStates: readonly LodgingCountState[]
): LodgingCountState {
  if (!lodging.visited) return "excluded";
  if (stayStates.some((s) => s === "visited")) return "visited";
  if (stayStates.some((s) => s === "planned")) return "planned";
  // Stays exist and not one of them counts. At stay level `excluded` is
  // reachable only through a stored "cancelled" (see `classifyStay`), so this
  // is the all-cancelled house and the record has already answered.
  if (stayStates.length > 0) return "excluded";
  // No stay to judge by — the user's own claim stands.
  return "visited";
}

/** Convenience for the common "only the ones that actually happened" filter. */
export function isVisited(state: LodgingCountState): boolean {
  return state === "visited";
}
