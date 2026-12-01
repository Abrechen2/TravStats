/**
 * Whether the dates a CHANGE mail names can be a change of the entry it was matched to. A parser
 * that takes a wrong year (booking.com "2026-08-18 → 2024-08-18", received 2026-08-18) or a
 * reference that names an unrelated stay a year away (a hotel mail of 2025 against a stay of
 * 2026) must not become an "update" the user applies with one tap: it is shown as an unclear
 * reading, with the entry as something to judge.
 */
const DAY_MS = 86_400_000;

/** A change that moves a start further than this is a different booking or a misread year. */
export const MAX_CHANGE_SHIFT_DAYS = 180;
/** A change cannot move a booking to before the mail that announces it (one day of slack). */
const BEFORE_MAIL_SLACK_DAYS = 1;

export type DateImplausibility = "dates_implausible" | "dates_far";

const at = (day: string) => Date.parse(`${day}T00:00:00.000Z`);

export function changeDatesImplausible(input: {
  /** The start day the mail names, `YYYY-MM-DD`. */
  mailed: string | null;
  /** The matched entry's current start day. */
  stored: string | null;
  receivedAt: Date | null;
}): DateImplausibility | null {
  const { mailed, stored, receivedAt } = input;
  if (!mailed || Number.isNaN(at(mailed))) return null;
  if (
    receivedAt &&
    at(mailed) < at(receivedAt.toISOString().slice(0, 10)) - BEFORE_MAIL_SLACK_DAYS * DAY_MS
  ) {
    return "dates_implausible";
  }
  if (stored && Math.abs(at(mailed) - at(stored)) > MAX_CHANGE_SHIFT_DAYS * DAY_MS) {
    return "dates_far";
  }
  return null;
}
