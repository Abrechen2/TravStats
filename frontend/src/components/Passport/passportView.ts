import type {
  Continent,
  Passport,
  PassportContinentGroup,
  PassportCountry,
  PassportEvidenceKind,
} from "../../types/passport";

/**
 * How the passport page reads the server's passport (passport-weltbilanz).
 * Presentation only: every number is the server's, this file only sorts,
 * filters and maps it onto colours and badges.
 */

/**
 * The denominator of "Länder besucht": the 193 UN members plus the two
 * observer states. The owner asked for it (2026-11-29) knowing that no count
 * is agreed; the KPI names it ("von 195") so the reader sees which one.
 */
export const WORLD_COUNTRIES = 195;
export const WORLD_CONTINENTS = 7;

/** The three evidence states the map and the cards colour by. */
export type EvidenceState = "visited" | "transfer" | "review";

/** Design tokens per state (`--ts-*`), never a raw colour. */
export const EVIDENCE_STATE_TOKEN: Record<EvidenceState, string> = {
  visited: "accent",
  transfer: "info",
  review: "bad",
};

/** One country as the map, the tooltip and the cards show it. */
export interface CountryView {
  code: string;
  state: EvidenceState;
  continent: Continent | null;
  days: number;
  trips: number | null;
  places: number | null;
  firstDate: string | null;
  lastDate: string | null;
  firstYear: number | null;
  lastYear: number | null;
  kinds: PassportEvidenceKind[];
  /** True when a track dwell is the only evidence ("Track: Aufenthalt"). */
  trackStay: boolean;
  /** Ground contact whose visit the records cannot decide (forgejo#299) — never shown as a decided transfer. */
  uncertain: boolean;
  /** The passport row; absent for a track country still to review. */
  row: PassportCountry | null;
}

/** A row's state: visited when it counts, otherwise ground contact only. */
export const rowState = (row: PassportCountry): EvidenceState =>
  (row.visited ?? row.counted) ? "visited" : "transfer";

/** Every country of the passport plus the track countries still to review. */
export function countryViews(passport: Passport): CountryView[] {
  const views: CountryView[] = passport.countries.map((row) => ({
    code: row.code,
    state: rowState(row),
    continent: row.continent,
    days: row.daysPresent,
    trips: row.trips ?? null,
    places: row.places ?? null,
    firstDate: row.firstDate ?? null,
    lastDate: row.lastDate ?? null,
    firstYear: row.firstYear,
    lastYear: row.lastYear,
    kinds: row.kinds,
    trackStay: row.kinds.length === 1 && row.kinds[0] === "track",
    uncertain: rowState(row) === "transfer" && row.visitUncertain === true,
    row,
  }));
  const known = new Set(views.map((v) => v.code));
  const review = new Map<string, CountryView>();
  for (const obs of passport.unconfirmedCountries ?? []) {
    if (known.has(obs.code)) continue;
    const prev = review.get(obs.code);
    review.set(obs.code, {
      code: obs.code,
      state: "review",
      continent: null,
      days: Math.max(prev?.days ?? 0, obs.observedDays),
      trips: null,
      places: null,
      firstDate: prev?.firstDate && prev.firstDate < obs.firstDate ? prev.firstDate : obs.firstDate,
      lastDate: prev?.lastDate && prev.lastDate > obs.lastDate ? prev.lastDate : obs.lastDate,
      firstYear: Number(obs.firstDate.slice(0, 4)),
      lastYear: Number(obs.lastDate.slice(0, 4)),
      kinds: ["track"],
      trackStay: false,
      uncertain: false,
      row: null,
    });
  }
  return [...views, ...review.values()];
}

/** Map fill per country code. */
export function evidenceStates(views: readonly CountryView[]): Map<string, EvidenceState> {
  return new Map(views.map((v) => [v.code, v.state]));
}

/** Visited countries per continent row of the band, in the server's row order. */
export function continentBars(
  passport: Passport
): Array<{ key: string; visited: number; total: number }> {
  return passport.groups.map((group: PassportContinentGroup) => {
    const rows = passport.continents.filter((c) => group.continents.includes(c.continent));
    return {
      key: group.key,
      visited: rows.reduce((sum, r) => sum + r.visited, 0),
      total: rows.reduce((sum, r) => sum + r.total, 0),
    };
  });
}

export type CardSort = "recent" | "days" | "name" | "first";
export const CARD_SORTS: readonly CardSort[] = ["recent", "days", "first", "name"];

const byDate = (a: string | null, b: string | null, desc: boolean): number => {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return desc ? b.localeCompare(a) : a.localeCompare(b);
};

/** Cards in one continent row (`all` for every one), sorted. */
export function visibleCards(
  views: readonly CountryView[],
  groups: readonly PassportContinentGroup[],
  filter: string,
  sort: CardSort,
  nameOf: (code: string) => string
): CountryView[] {
  const group = groups.find((g) => g.key === filter);
  const kept = group
    ? views.filter((v) => v.continent !== null && group.continents.includes(v.continent))
    : [...views];
  const name = (a: CountryView, b: CountryView) => nameOf(a.code).localeCompare(nameOf(b.code));
  return kept.sort((a, b) => {
    switch (sort) {
      case "days":
        return b.days - a.days || name(a, b);
      case "first":
        return byDate(a.firstDate, b.firstDate, false) || name(a, b);
      case "name":
        return name(a, b);
      default:
        return byDate(a.lastDate, b.lastDate, true) || name(a, b);
    }
  });
}

/** Years the picker offers: from the first evidence year to the current one, newest first. */
export function pickerYears(passport: Passport | null, currentYear: number): number[] {
  const first = passport?.summary.firstStampYear ?? null;
  const fromChart = passport?.insights?.countriesByYear[0]?.year ?? null;
  const start = Math.min(first ?? currentYear, fromChart ?? currentYear);
  const out: number[] = [];
  for (let y = currentYear; y >= start; y--) out.push(y);
  return out;
}
