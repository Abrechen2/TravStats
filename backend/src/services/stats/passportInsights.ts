/**
 * What the passport page tells beyond the country list (passport-weltbilanz,
 * owner decision 2026-11-29): days abroad, transfer airports, new countries per
 * year, the milestones that replaced the stamps, and the next ones still open.
 *
 * Every figure is read off the SAME evidence inputs the country fold reads
 * (`./passport.ts`), so a milestone can never name a country the list does not
 * have. Abstention holds throughout: an undated record dates no milestone, a
 * trip without both days cannot be the longest, and an account without a home
 * airport has no farthest point — the milestone is absent, never a zero.
 */
import { toCountryCode, type EvidenceInput, type EvidenceKind } from "../../shared/countryEvidence";
import { haversineKm } from "../../shared/geo/haversine";
import { CONTINENTS, type Continent } from "../../utils/continents";
import { flightDay, FLOWN, type PassportFlight } from "./flightEvidence";
import { evidenceDays } from "./passportYear";

/** A trip as the milestones read it: two local days, both required to measure. */
export interface PassportTrip {
  id: string;
  name: string;
  startDay: string | null;
  endDay: string | null;
  /** `planned | in_progress | completed`; only a completed trip can be the longest. */
  status?: string;
}

export type PassportMilestoneKind =
  | "firstOutsideEurope"
  | "countryCount"
  | "continent"
  | "airportCount"
  | "longestTrip"
  | "farthestPoint";

export interface PassportMilestone {
  kind: PassportMilestoneKind;
  /** The count reached (10th country, 3rd continent, 100th airport); null where none applies. */
  n: number | null;
  /** `YYYY-MM-DD` the milestone was reached. Never null: an undated record reaches none. */
  date: string;
  countryCode: string | null;
  continent: Continent | null;
  iata: string | null;
  /** The kind of record that dated it (flight, lodging, …); null for a trip milestone. */
  evidence: EvidenceKind | null;
  /** The trip whose days hold `date`, the shortest one when several do. */
  tripId: string | null;
  tripName: string | null;
  /** Trip length in days (`longestTrip`). */
  days: number | null;
  /** Great-circle km from home (`farthestPoint`). */
  km: number | null;
}

export type PassportNextMilestone =
  | { kind: "countryCount" | "airportCount"; target: number; current: number }
  | { kind: "continent"; continents: Continent[] };

export interface PassportInsights {
  /** Distinct days any record places the traveller outside the home countries, in scope. */
  daysAbroad: number;
  /** The same, in the current year (or the selected one). */
  daysAbroadThisYear: number;
  newAirportsThisYear: number;
  newContinentsThisYear: number;
  /** Airports in scope where every recorded use was a change of planes. */
  transferAirports: number;
  topAirport: { iata: string; uses: number } | null;
  /** New visited countries per year, lifetime, gaps filled with zero. */
  countriesByYear: Array<{ year: number; count: number }>;
  milestones: PassportMilestone[];
  next: PassportNextMilestone[];
}

export const COUNTRY_MILESTONES = [10, 25, 50, 75, 100, 150] as const;
export const AIRPORT_MILESTONES = [50, 100, 150, 200, 300, 500] as const;
/** The next target shown for countries tops out at the world's 195. */
const COUNTRY_TARGETS = [...COUNTRY_MILESTONES, 195] as const;
/** A change of planes: the next departure from the arrival airport within a day. */
const CONNECTION_MAX_MS = 24 * 60 * 60_000;

const VISIT_TIERS = new Set(["visited", "slept"]);
const year = (day: string): number => Number(day.slice(0, 4));

type FirstVisit = { code: string; date: string; kind: EvidenceKind };

/** The earliest dated visit per country; a home country falls back to its earliest record. */
export function firstVisits(
  inputs: readonly EvidenceInput[],
  counted: ReadonlySet<string>
): FirstVisit[] {
  const visit = new Map<string, FirstVisit>();
  const any = new Map<string, FirstVisit>();
  for (const input of inputs) {
    const code = toCountryCode(input.country);
    if (!code || !counted.has(code)) continue;
    const days = [...evidenceDays(input)].sort();
    if (days.length === 0) continue;
    const candidate = { code, date: days[0], kind: input.kind };
    const target = VISIT_TIERS.has(input.tier) ? visit : any;
    const known = target.get(code);
    if (!known || candidate.date < known.date) target.set(code, candidate);
  }
  for (const [code, first] of any) if (!visit.has(code)) visit.set(code, first);
  return [...visit.values()].sort(
    (a, b) => a.date.localeCompare(b.date) || a.code.localeCompare(b.code)
  );
}

/** The shortest trip whose days hold `day`. */
function tripOn(trips: readonly PassportTrip[], day: string): PassportTrip | null {
  let best: PassportTrip | null = null;
  for (const trip of trips) {
    if (!trip.startDay || !trip.endDay || day < trip.startDay || day > trip.endDay) continue;
    if (!best || spanDays(trip) < spanDays(best)) best = trip;
  }
  return best;
}

function spanDays(trip: PassportTrip): number {
  if (!trip.startDay || !trip.endDay) return 0;
  const ms = Date.parse(`${trip.endDay}T00:00:00Z`) - Date.parse(`${trip.startDay}T00:00:00Z`);
  return Number.isFinite(ms) && ms >= 0 ? Math.round(ms / 86_400_000) + 1 : 0;
}

const blank = (
  kind: PassportMilestoneKind,
  date: string,
  trips: readonly PassportTrip[]
): PassportMilestone => {
  const trip = tripOn(trips, date);
  return {
    kind,
    n: null,
    date,
    countryCode: null,
    continent: null,
    iata: null,
    evidence: null,
    tripId: trip?.id ?? null,
    tripName: trip?.name ?? null,
    days: null,
    km: null,
  };
};

export interface MilestoneInput {
  inputs: readonly EvidenceInput[];
  counted: ReadonlySet<string>;
  continentOf: (code: string) => Continent | null;
  /** First use of each airport, lifetime. */
  stamps: ReadonlyArray<{ iata: string; country: string | null; date: string | null }>;
  flights: readonly PassportFlight[];
  homeIatas: readonly string[];
  trips: readonly PassportTrip[];
  today: string;
}

/** Every milestone reached, oldest first. */
export function deriveMilestones(m: MilestoneInput): PassportMilestone[] {
  const out: PassportMilestone[] = [];
  const visits = firstVisits(m.inputs, m.counted);
  const withVisit = (kind: PassportMilestoneKind, v: FirstVisit, n: number | null) => ({
    ...blank(kind, v.date, m.trips),
    n,
    countryCode: v.code,
    continent: m.continentOf(v.code),
    evidence: v.kind,
  });

  const outside = visits.find((v) => {
    const continent = m.continentOf(v.code);
    return continent !== null && continent !== "Europe";
  });
  if (outside) out.push(withVisit("firstOutsideEurope", outside, null));
  for (const n of COUNTRY_MILESTONES) {
    if (visits.length >= n) out.push(withVisit("countryCount", visits[n - 1], n));
  }
  const seen = new Set<Continent>();
  for (const v of visits) {
    const continent = m.continentOf(v.code);
    if (!continent || seen.has(continent)) continue;
    seen.add(continent);
    out.push(withVisit("continent", v, seen.size));
  }

  const airports = m.stamps
    .filter((s): s is { iata: string; country: string | null; date: string } => s.date !== null)
    .sort((a, b) => a.date.localeCompare(b.date) || a.iata.localeCompare(b.iata));
  for (const n of AIRPORT_MILESTONES) {
    const s = airports[n - 1];
    if (!s) continue;
    out.push({
      ...blank("airportCount", s.date, m.trips),
      n,
      iata: s.iata,
      countryCode: s.country,
      evidence: "flight",
    });
  }

  const longest = m.trips
    .filter(
      (t) =>
        t.startDay &&
        t.endDay &&
        t.endDay <= m.today &&
        spanDays(t) > 0 &&
        (t.status === undefined || t.status === "completed")
    )
    .sort(
      (a, b) => spanDays(b) - spanDays(a) || (a.startDay ?? "").localeCompare(b.startDay ?? "")
    )[0];
  if (longest?.startDay) {
    out.push({
      ...blank("longestTrip", longest.startDay, []),
      tripId: longest.id,
      tripName: longest.name,
      days: spanDays(longest),
    });
  }

  const far = farthestAirport(m.flights, m.homeIatas, m.stamps);
  if (far) {
    out.push({
      ...blank("farthestPoint", far.date, m.trips),
      iata: far.iata,
      countryCode: far.country,
      km: far.km,
      evidence: "flight",
    });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.kind.localeCompare(b.kind));
}

/** The flown airport farthest from the first home airport with known coordinates. */
function farthestAirport(
  flights: readonly PassportFlight[],
  homeIatas: readonly string[],
  stamps: MilestoneInput["stamps"]
): { iata: string; country: string | null; date: string; km: number } | null {
  const coords = new Map<string, { lat: number; lon: number }>();
  for (const f of flights) {
    if (!FLOWN.has(f.status)) continue;
    if (f.depIata) coords.set(f.depIata.toUpperCase(), { lat: f.depLat, lon: f.depLon });
    if (f.arrIata) coords.set(f.arrIata.toUpperCase(), { lat: f.arrLat, lon: f.arrLon });
  }
  const valid = (c: { lat: number; lon: number } | undefined) =>
    c !== undefined &&
    Number.isFinite(c.lat) &&
    Number.isFinite(c.lon) &&
    !(c.lat === 0 && c.lon === 0);
  const home = homeIatas.map((i) => coords.get(i.toUpperCase())).find(valid);
  if (!home) return null;
  let best: { iata: string; country: string | null; date: string; km: number } | null = null;
  for (const s of stamps) {
    const c = coords.get(s.iata);
    if (!s.date || !valid(c)) continue;
    const km = Math.round(haversineKm(home, c!));
    if (!best || km > best.km) best = { iata: s.iata, country: s.country, date: s.date, km };
  }
  return best && best.km > 0 ? best : null;
}

/** The next milestones still open, from the figures in scope. */
export function nextMilestones(
  visitedCountries: number,
  airports: number,
  continentsVisited: ReadonlySet<Continent>
): PassportNextMilestone[] {
  const out: PassportNextMilestone[] = [];
  const country = COUNTRY_TARGETS.find((t) => t > visitedCountries);
  if (country) out.push({ kind: "countryCount", target: country, current: visitedCountries });
  const missing = CONTINENTS.filter((c) => !continentsVisited.has(c));
  if (missing.length > 0) out.push({ kind: "continent", continents: [...missing] });
  const airport = AIRPORT_MILESTONES.find((t) => t > airports);
  if (airport) out.push({ kind: "airportCount", target: airport, current: airports });
  return out;
}

/** Each country's attested days, sorted — the union the fold counts as `daysPresent`. */
export function countryDays(inputs: readonly EvidenceInput[]): Map<string, string[]> {
  const sets = new Map<string, Set<string>>();
  for (const input of inputs) {
    const code = toCountryCode(input.country);
    if (!code) continue;
    const set = sets.get(code) ?? new Set<string>();
    for (const d of evidenceDays(input)) set.add(d);
    sets.set(code, set);
  }
  return new Map([...sets].map(([code, set]) => [code, [...set].sort()]));
}

/** How many trips hold at least one of the (sorted) days. */
export function tripsTouching(days: readonly string[], trips: readonly PassportTrip[]): number {
  let n = 0;
  for (const trip of trips) {
    if (!trip.startDay || !trip.endDay) continue;
    let lo = 0;
    let hi = days.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (days[mid] < trip.startDay) lo = mid + 1;
      else hi = mid;
    }
    if (lo < days.length && days[lo] <= trip.endDay) n += 1;
  }
  return n;
}

/** Airports where every use was a change of planes, and the most used airport. */
export function airportUse(
  flights: readonly PassportFlight[],
  inScope: ReadonlySet<string>
): { transferAirports: number; topAirport: { iata: string; uses: number } | null } {
  const flown = flights
    .filter((f) => FLOWN.has(f.status))
    .map((f) => ({ f, at: (f.departureInstant ?? f.departureTime)?.getTime() ?? null }))
    .filter((x): x is { f: PassportFlight; at: number } => x.at !== null)
    .sort((a, b) => a.at - b.at);
  const uses = new Map<string, number>();
  const connecting = new Map<string, number>();
  const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);
  for (let i = 0; i < flown.length; i++) {
    const { f } = flown[i];
    const dep = f.depIata?.toUpperCase();
    const arr = f.arrIata?.toUpperCase();
    if (dep) bump(uses, dep);
    if (arr) bump(uses, arr);
    const next = flown[i + 1]?.f;
    if (!arr || !next || next.depIata?.toUpperCase() !== arr) continue;
    const landed = (f.arrivalInstant ?? null)?.getTime();
    const left = (next.departureInstant ?? next.departureTime)?.getTime();
    const gap = landed !== undefined && left !== undefined ? left - landed : null;
    const sameDay = gap === null && flightDay(f) !== null && flightDay(f) === flightDay(next);
    if ((gap !== null && gap >= 0 && gap <= CONNECTION_MAX_MS) || sameDay) {
      // Both the arrival and the onward departure are uses of a connection.
      bump(connecting, arr);
      bump(connecting, arr);
    }
  }
  let transferAirports = 0;
  let topAirport: { iata: string; uses: number } | null = null;
  for (const [iata, n] of uses) {
    if (!inScope.has(iata)) continue;
    if ((connecting.get(iata) ?? 0) >= n) transferAirports += 1;
    if (!topAirport || n > topAirport.uses || (n === topAirport.uses && iata < topAirport.iata))
      topAirport = { iata, uses: n };
  }
  return { transferAirports, topAirport };
}

/** New visited countries per year, from first visits; gaps filled with zero. */
export function countriesPerYear(
  visits: readonly { date: string }[]
): Array<{ year: number; count: number }> {
  if (visits.length === 0) return [];
  const counts = new Map<number, number>();
  for (const v of visits) counts.set(year(v.date), (counts.get(year(v.date)) ?? 0) + 1);
  const years = [...counts.keys()];
  const out: Array<{ year: number; count: number }> = [];
  for (let y = Math.min(...years); y <= Math.max(...years); y++)
    out.push({ year: y, count: counts.get(y) ?? 0 });
  return out;
}

/** Distinct days outside the home countries, and how many of them fall in `inYear`. */
export function daysAbroad(
  days: ReadonlyMap<string, readonly string[]>,
  home: ReadonlySet<string>,
  inYear: number
): { total: number; inYear: number } {
  const all = new Set<string>();
  for (const [code, list] of days) if (!home.has(code)) for (const d of list) all.add(d);
  let n = 0;
  for (const d of all) if (year(d) === inYear) n += 1;
  return { total: all.size, inYear: n };
}

export interface InsightInput extends MilestoneInput {
  /** The inputs in scope (the year's, or all of them). */
  scopedInputs: readonly EvidenceInput[];
  homeCountries: ReadonlySet<string>;
  /** Airports in scope (the year's stamps). */
  scopedAirports: ReadonlySet<string>;
  thisYear: number;
  visitedCountries: number;
  continentsVisited: ReadonlySet<Continent>;
}

/** The page's insights plus each country's first/last day and trip count, for one scope. */
export function buildInsights(a: InsightInput): {
  insights: PassportInsights;
  perCountry: Map<string, { firstDate: string | null; lastDate: string | null; trips: number }>;
} {
  const days = countryDays(a.scopedInputs);
  const abroad = daysAbroad(days, a.homeCountries, a.thisYear);
  const milestones = deriveMilestones(a);
  const { transferAirports, topAirport } = airportUse(a.flights, a.scopedAirports);
  const perCountry = new Map(
    [...days].map(([code, list]) => [
      code,
      {
        firstDate: list[0] ?? null,
        lastDate: list[list.length - 1] ?? null,
        trips: tripsTouching(list, a.trips),
      },
    ])
  );
  return {
    insights: {
      daysAbroad: abroad.total,
      daysAbroadThisYear: abroad.inYear,
      newAirportsThisYear: a.stamps.filter((s) => s.date !== null && year(s.date) === a.thisYear)
        .length,
      newContinentsThisYear: milestones.filter(
        (m) => m.kind === "continent" && year(m.date) === a.thisYear
      ).length,
      transferAirports,
      topAirport,
      countriesByYear: countriesPerYear(firstVisits(a.inputs, a.counted)),
      milestones,
      next: nextMilestones(a.visitedCountries, a.scopedAirports.size, a.continentsVisited),
    },
    perCountry,
  };
}
