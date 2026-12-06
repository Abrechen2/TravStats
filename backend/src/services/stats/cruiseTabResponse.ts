/**
 * The wire shape of `GET /stats/cruise`, assembled in one place.
 *
 * Lifted out of `routes/stats.ts` when that router was already past the
 * 800-line limit and this endpoint grew a money figure. The handler's own work
 * is loading, guarding and answering; WHAT the cruise tab receives — which
 * sets become sorted arrays, which vocabulary each country list speaks, where
 * the base-currency total comes from — is one decision per field and belongs
 * beside the other cruise stats services.
 *
 * The return type is the Zod schema's own, so the spec and the handler cannot
 * say different things (forgejo#52): a field added here without a line in
 * `schemas/statsCruise.ts` does not compile.
 */
import type { CruiseStatsResponse } from "../../schemas/statsCruise";
import type { CruiseStats } from "../../utils/cruiseStats";
import { isoCodes } from "./countryStats";
import { cruiseTotalSpendBase } from "./cruiseSpendBase";
import type { CruiseStatsRow } from "./cruiseStatsData";

export function buildCruiseTabResponse(
  stats: CruiseStats,
  rows: readonly CruiseStatsRow[],
  baseCurrency: string,
  /** Not derivable from `rows` (those START in the year): `loadCruiseDaysAboard`. */
  daysAboard: number | null
): CruiseStatsResponse {
  return {
    daysAboard,
    // Counts + ladders
    cruisesCount: stats.cruisesCount,
    cruisePortsUnique: stats.cruisePortsUnique,
    cruisePortsSingleMax: stats.cruisePortsSingleMax,
    cruiseShipsUnique: stats.cruiseShipsUnique,
    cruiseLinesUnique: stats.cruiseLinesUnique,
    cruiseLineLoyaltyMax: stats.cruiseLineLoyaltyMax,
    // Ranked by how often they were sailed, ties alphabetical. The
    // cross-domain tile slices the first five and labels them "Top", so a
    // purely alphabetical list put AIDA and Costa there for their
    // initials rather than for having been sailed.
    cruiseLines: Array.from(stats.cruiseLines).sort((a, b) => {
      const diff = (stats.cruiseLineCounts[b] ?? 0) - (stats.cruiseLineCounts[a] ?? 0);
      return diff !== 0 ? diff : a.localeCompare(b);
    }),
    resolvedPortCalls: stats.resolvedPortCalls,
    seaDays: stats.seaDays,
    seaDaysStreak: stats.seaDaysStreak,
    // River vs ocean (#359): the share of the count and of the distance that
    // was sailed on rivers. Sea days above already leave river cruises out.
    riverCruisesCount: stats.riverCruisesCount,
    riverDistanceKm: Math.round(stats.riverDistanceKm),
    // Regions + countries (lists already in API; counts derived
    // client-side)
    regions: Array.from(stats.regions).sort(),
    regionVisitCounts: stats.regionVisitCounts,
    // Display vocabulary: English names, rendered as-is in the cruise
    // tab's country tag cloud. Do NOT switch these to codes.
    countries: Array.from(stats.countries).sort(),
    // Counting vocabulary: ISO alpha-2, so the cross-domain KPI can union
    // these with the airport catalogue's codes without counting "Germany"
    // and "DE" as two countries. Ports whose name does not resolve are
    // dropped from the COUNT rather than counted under their raw name —
    // an unresolvable name cannot be deduplicated against anything.
    countriesIso: isoCodes(stats.countries),
    // Year-scoped counterpart — see the CruiseStats doc comment. Keyed by
    // the cruise's start year so the overview's "countries visited" tile
    // can answer for a selected year instead of showing the lifetime set
    // with a delta on top that could only ever read zero.
    countriesByYear: Object.fromEntries(
      [...stats.countriesByYear.entries()].map(([year, set]) => [String(year), isoCodes(set)])
    ),
    // Distance metrics (added 2026-04-25 with the schematic-routes
    // pipeline; long-overdue exposure to the stats UI)
    totalDistanceKm: Math.round(stats.totalDistanceKm),
    longestLegKm: Math.round(stats.longestLegKm),
    // Trip-shape derivations
    totalPortCalls: stats.totalPortCalls,
    totalCruiseDays: stats.totalCruiseDays,
    // Every row carries the account's one answer; no rows, nothing left out.
    seaDaysCounted: rows.every((row) => row.input.countSeaDays !== false),
    // Cabin / deck signals
    hasBalconyCabin: stats.hasBalconyCabin,
    hasSuiteCabin: stats.hasSuiteCabin,
    maxDeck: stats.maxDeck,
    // Achievement-style flags
    hasCanalTransit: stats.hasCanalTransit,
    hasPolar: stats.hasPolar,
    hasColdWater: stats.hasColdWater,
    hasDatelineCrossing: stats.hasDatelineCrossing,
    hasBirthdayAtSea: stats.hasBirthdayAtSea,
    hasNewYearsAtSea: stats.hasNewYearsAtSea,
    // The one money figure on this tab that is a single number. The rows
    // beside it stay per-currency; this is the base-currency sum, and the
    // rule is `services/stats/cruiseSpendBase.ts` — the SAME one the
    // evidence panel answers `metric:cruiseTotalSpend` with, so the tile
    // and the panel cannot drift apart. Folding it on the client would be
    // a second spelling of it.
    totalSpendBase: cruiseTotalSpendBase(rows, baseCurrency),
    topPort: topPortOf(rows),
    topShip: topShipOf(rows),
  };
}

const DAY_MS = 86_400_000;

/** The key with the highest count; ties go to the alphabetically first name. Null on an empty tally. */
function topOf(tally: ReadonlyMap<string, number>): { name: string; count: number } | null {
  let best: { name: string; count: number } | null = null;
  for (const [name, count] of tally) {
    if (best === null || count > best.count || (count === best.count && name < best.name)) {
      best = { name, count };
    }
  }
  return best;
}

function topPortOf(rows: readonly CruiseStatsRow[]): { name: string; calls: number } | null {
  const calls = new Map<number, { name: string; count: number }>();
  for (const row of rows) {
    // The effective sequence: departure, the stops in order, arrival. A departure or arrival
    // port that is also the neighbouring stop is one call, not two.
    const sequence = [
      row.input.departurePort,
      ...row.input.stops.map((s) => (s.isAtSea ? null : s.port)),
      row.input.arrivalPort,
    ].filter((p): p is NonNullable<typeof p> => p != null);
    sequence.forEach((port, i) => {
      if (i > 0 && sequence[i - 1].id === port.id) return;
      const seen = calls.get(port.id);
      calls.set(port.id, {
        name: seen?.name ?? (port.city ?? port.name).trim(),
        count: (seen?.count ?? 0) + 1,
      });
    });
  }
  let best: { name: string; count: number } | null = null;
  for (const entry of calls.values()) {
    if (entry.name === "") continue;
    if (
      best === null ||
      entry.count > best.count ||
      (entry.count === best.count && entry.name < best.name)
    ) {
      best = entry;
    }
  }
  return best && { name: best.name, calls: best.count };
}

function topShipOf(rows: readonly CruiseStatsRow[]): { name: string; days: number } | null {
  const days = new Map<string, number>();
  for (const row of rows) {
    const { startDate, endDate } = row.input;
    if (!row.shipName || !startDate || !endDate) continue;
    const aboard = Math.floor((endDate.getTime() - startDate.getTime()) / DAY_MS) + 1;
    if (aboard > 0) days.set(row.shipName, (days.get(row.shipName) ?? 0) + aboard);
  }
  const top = topOf(days);
  return top && { name: top.name, days: top.count };
}
