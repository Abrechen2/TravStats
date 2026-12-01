import { stayNights, staySortKey } from "../lodgingDateDisplay";
import { stayCheckIn } from "../entityTimes";
import type { LodgingStay, StayStatus } from "../../types/lodging";

export type StaySortKey = "date" | "nights" | "price" | "rating";
export type StayPurposeFilter = "all" | "private" | "business" | "unknown";

export interface StaysListQuery {
  search: string;
  sort: StaySortKey;
  /** Descending is the default of every key: newest, longest, dearest, best first. */
  ascending: boolean;
  /** "all" or a four-digit year of the check-in. */
  year: string;
  status: StayStatus | "all";
  purpose: StayPurposeFilter;
}

export const DEFAULT_STAYS_QUERY: StaysListQuery = {
  search: "",
  sort: "date",
  ascending: false,
  year: "all",
  status: "all",
  purpose: "all",
};

/** Rows shown per step; "load more" adds this many. */
export const STAYS_PAGE_SIZE = 50;

/**
 * A stay's price in the base currency, or null when it cannot be stated: converted at save time,
 * or already in the base currency. An unconvertible stay is never guessed at — it sorts last.
 */
export function stayBasePrice(stay: LodgingStay, baseCurrency: string): number | null {
  if (stay.totalPrice === null) return null;
  if (stay.totalPriceBase !== null) return stay.totalPriceBase;
  return stay.currency === baseCurrency ? stay.totalPrice : null;
}

export const stayYear = (stay: LodgingStay): string | null => {
  const day = stayCheckIn(stay)?.date ?? null;
  return day ? day.slice(0, 4) : null;
};

/** The years that occur among the stays, newest first. */
export function stayYears(stays: readonly LodgingStay[]): string[] {
  return [...new Set(stays.map(stayYear).filter((y): y is string => y !== null))].sort().reverse();
}

const norm = (s: string | null | undefined): string => (s ?? "").toLocaleLowerCase();

/** Filter then sort. Search covers the trip name, the room and the booking number. */
export function selectStays(
  stays: readonly LodgingStay[],
  query: StaysListQuery,
  ctx: { tripNameById: Readonly<Record<string, string>>; baseCurrency: string }
): LodgingStay[] {
  const needle = norm(query.search.trim());
  const matches = (s: LodgingStay): boolean => {
    if (query.year !== "all" && stayYear(s) !== query.year) return false;
    if (query.status !== "all" && s.status !== query.status) return false;
    if (query.purpose !== "all" && (s.purpose ?? "unknown") !== query.purpose) return false;
    if (needle === "") return true;
    const hay = [
      s.tripId ? ctx.tripNameById[s.tripId] : null,
      s.roomCategory,
      s.roomNumber,
      s.bookingReference,
    ];
    return hay.some((h) => norm(h).includes(needle));
  };
  const value = (s: LodgingStay): number | null => {
    switch (query.sort) {
      case "nights":
        return stayNights(s);
      case "price":
        return stayBasePrice(s, ctx.baseCurrency);
      case "rating":
        return s.ratingOverall;
      default: {
        const k = staySortKey(s);
        return Number.isFinite(k) ? k : null;
      }
    }
  };
  const dir = query.ascending ? 1 : -1;
  return stays
    .filter(matches)
    .map((s, i) => ({ s, i, v: value(s) }))
    .sort((a, b) => {
      // A stay without the figure sorts last in either direction.
      if (a.v === null || b.v === null) return a.v === b.v ? a.i - b.i : a.v === null ? 1 : -1;
      return a.v === b.v ? a.i - b.i : (a.v - b.v) * dir;
    })
    .map((x) => x.s);
}
