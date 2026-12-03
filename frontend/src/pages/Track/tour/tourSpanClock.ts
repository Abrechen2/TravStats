import { toLocal, wallClockPartsOrNull } from "../../../shared/time/zone";

/**
 * The "Tour aus Track" pickers read and write a wall clock on the profile
 * zone (`YYYY-MM-DDTHH:MM`, what `<input type="datetime-local">` holds). Never
 * the device's zone: the day view the user tapped is drawn on the profile one.
 */

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

export const localClockOf = (ms: number, zone: string): string =>
  toLocal(ms, zone).local.slice(0, 16);

function wallMs(instantMs: number, zone: string): number | null {
  const p = wallClockPartsOrNull(new Date(instantMs), zone);
  return p ? Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) : null;
}

/** The instant a wall clock names in `zone`; null for a malformed clock or one a DST gap skips. */
export function instantOfLocal(local: string, zone: string): number | null {
  const m = LOCAL.exec(local);
  if (!m) return null;
  const wall = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  if (Number.isNaN(wall)) return null;
  let guess = wall;
  for (let i = 0; i < 2; i++) {
    const seen = wallMs(guess, zone);
    if (seen === null) return null;
    guess -= seen - wall;
  }
  return wallMs(guess, zone) === wall ? guess : null;
}
