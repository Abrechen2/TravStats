const ISO_DAY = /^(\d{4}-\d{2}-\d{2})(?:$|T)/;

/**
 * The day a pending create lands on: the earliest date or ISO timestamp among
 * its facts (departure, check-in, start). Null when it carries none. The inbox
 * compares it with the receiving trip's dates and warns past
 * `TRIP_LINK_REACH_DAYS` (forgejo#469) — a day or two of zone drift does not
 * matter at that scale, so the UTC day is enough.
 */
export function entryDayOf(facts: Readonly<Record<string, unknown>>): string | null {
  let best: string | null = null;
  for (const value of Object.values(facts)) {
    let day: string | null = null;
    if (value instanceof Date && !Number.isNaN(value.getTime())) {
      day = value.toISOString().slice(0, 10);
    } else if (typeof value === "string") {
      day = ISO_DAY.exec(value)?.[1] ?? null;
    }
    if (day !== null && (best === null || day < best)) best = day;
  }
  return best;
}
