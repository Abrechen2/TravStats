import { LocalTimeNonexistentError } from "../../shared/time/errors";
import { toInstant, toLocal } from "../../shared/time/instant";

/**
 * A wall clock the zone skipped (spring forward) is on no clock, so the zone completion never
 * places it by itself (ADR 0002 D3). Only the account's explicit per-entry choice does
 * (owner, 2026-12-12):
 *
 * - `earlier` — the clock read with the offset AFTER the gap: Berlin's 02:30 on the last Sunday
 *   of March becomes 00:30Z, which that clock shows as 01:30;
 * - `later` — the clock read with the offset BEFORE the gap: 01:30Z, shown as 03:30 (what a
 *   machine source gets, `toInstant(..., { origin: "machine" })`).
 */

export type GapChoice = "earlier" | "later";
export const GAP_CHOICES: readonly GapChoice[] = ["earlier", "later"];

export interface WallInstant {
  utc: Date;
  ambiguous: boolean;
  /** The wall clock fell into a gap and was placed by the choice. */
  gapped: boolean;
}

/** `+02:00` → 120. */
export function offsetMinutes(offset: string): number {
  const sign = offset.startsWith("-") ? -1 : 1;
  const [h, m] = offset.slice(1).split(":").map(Number);
  return sign * (h * 60 + m);
}

/**
 * The instant of a typed wall clock (`YYYY-MM-DDTHH:mm[:ss]`) at `zone`. Null when the clock is
 * in a gap and no choice was given; any other failure throws.
 */
export function wallToInstant(local: string, zone: string, gap?: GapChoice): WallInstant | null {
  try {
    const r = toInstant(local, zone, { origin: "typed" });
    return { utc: r.utc, ambiguous: r.ambiguous, gapped: false };
  } catch (error) {
    if (!(error instanceof LocalTimeNonexistentError)) throw error;
    if (!gap) return null;
  }
  const later = toInstant(local, zone, { origin: "machine" }).utc;
  if (gap === "later") return { utc: later, ambiguous: false, gapped: true };
  const guessMs = Date.parse(`${local.length === 16 ? `${local}:00` : local}Z`);
  const after = offsetMinutes(toLocal(later, zone).offset);
  return { utc: new Date(guessMs - after * 60_000), ambiguous: false, gapped: true };
}
