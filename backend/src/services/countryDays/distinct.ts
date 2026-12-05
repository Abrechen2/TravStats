/**
 * Readers count DISTINCT (country, date) per source (ADR 0004 §7). `country_days` is keyed by
 * `(user, date, country, source, day_rule)`, so the one date of the account's cutover seam can
 * hold two rows of a source — one cut in UTC, one in travel-local days — each carrying the
 * points that fell in its own window. Every instant is in exactly one row, so the day's figures
 * are the SUM; a reader that counted rows would count the seam day's country twice.
 */

export type CountryDayLike = {
  date: Date;
  countryCode: string;
  pointCount: number;
  airportPointCount?: number;
  partialWindow?: boolean;
  source?: string;
};

export function collapseCountryDays<T extends CountryDayLike>(rows: readonly T[]): T[] {
  const merged = new Map<string, T>();
  for (const row of rows) {
    const key = `${row.date.getTime()} ${row.countryCode} ${row.source ?? ""}`;
    const seen = merged.get(key);
    if (!seen) {
      merged.set(key, row);
      continue;
    }
    merged.set(key, {
      ...seen,
      pointCount: seen.pointCount + row.pointCount,
      ...(seen.airportPointCount !== undefined
        ? { airportPointCount: seen.airportPointCount + (row.airportPointCount ?? 0) }
        : {}),
      ...(seen.partialWindow !== undefined
        ? { partialWindow: seen.partialWindow || row.partialWindow === true }
        : {}),
    });
  }
  return [...merged.values()];
}
