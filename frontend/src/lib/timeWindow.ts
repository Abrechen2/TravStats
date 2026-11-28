/**
 * The globe's time window — ONE rule for every dated layer.
 *
 * The slider used to filter flights and cruises only, so a reader who scrubbed
 * to 1998 still saw places, roadtrips, rail and lodging from every later year.
 * Every layer now asks `isInTimeWindow` (or `partitionByWindow`), so a domain
 * cannot answer the question differently from its neighbour.
 *
 * Instants are read with `Date.parse` (ISO strings are zoned by themselves; a
 * bare `YYYY-MM-DD` is UTC midnight) — nothing here reads the host's zone.
 */

/** Epoch milliseconds, inclusive on both ends; `-Infinity` = open at the start. */
export interface TimeWindow {
  from: number;
  to: number;
}

/** One dated record of an entry: when it starts and, for a span, when it ends. */
export type DatedRange = readonly [start: string | null | undefined, end?: string | null];

const DAY_MS = 86_400_000;
/** A bare day, or the midnight-UTC instant a day serialises to (`toISOString()` of a date). */
const WHOLE_DAY = /^\d{4}-\d{2}-\d{2}(T00:00:00(\.0+)?Z)?$/;

const parse = (iso: string | null | undefined): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
};

/** A day (bare or midnight-UTC) as an END covers the whole day (a check-out on the window's last day counts). */
const parseEnd = (iso: string | null | undefined): number | null => {
  const t = parse(iso);
  return t !== null && iso && WHOLE_DAY.test(iso) ? t + DAY_MS - 1 : t;
};

/**
 * Whether a dated entry belongs to the window. With an `end` the entry is a span
 * and shows when it OVERLAPS the window; without one it is a point. An entry
 * with no usable start date is NOT in the window (`false`): when a window is
 * active an undated entry is hidden, never shown under a year it may not belong
 * to. `window === null` means no window is active — everything is in.
 */
export function isInTimeWindow(
  window: TimeWindow | null,
  start: string | null | undefined,
  end?: string | null
): boolean {
  if (window === null) return true;
  const s = parse(start);
  if (s === null) return false;
  // A day-only point (a day tour with no end) occupies its whole day too.
  const e = Math.max(s, parseEnd(end) ?? parseEnd(start) ?? s);
  return s <= window.to && e >= window.from;
}

export interface WindowPartition<T> {
  shown: T[];
  /** Entries that carry records but no usable date — hidden while a window is active. */
  undated: number;
}

/**
 * Splits entries by the window. `rangesOf` lists an entry's dated records (a
 * lodging's stays, a place's visits, a ride's one range); the entry shows when
 * ANY record is in the window. An entry with records but none dated is counted
 * in `undated`; one with no records at all (a wishlist place) is simply hidden.
 */
export function partitionByWindow<T>(
  items: readonly T[],
  window: TimeWindow | null,
  rangesOf: (item: T) => readonly DatedRange[]
): WindowPartition<T> {
  if (window === null) return { shown: items as T[], undated: 0 };
  const shown: T[] = [];
  let undated = 0;
  for (const item of items) {
    const ranges = rangesOf(item);
    if (ranges.some(([s, e]) => isInTimeWindow(window, s, e))) shown.push(item);
    else if (ranges.length > 0 && ranges.every(([s]) => parse(s) === null)) undated += 1;
  }
  return { shown, undated };
}
