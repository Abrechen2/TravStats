import { api } from "./client";

/**
 * Time at places (contract: docs/superpowers/specs/2026-11-29-time-at-places.md).
 * Every figure is measured, never assumed: `value` is null with a `reason`
 * when its days were not measured well enough — never 0.
 */

export type AbstainReason = "noData" | "thinCoverage" | "noPlace" | "privacyZone";

export interface Coverage {
  measuredDays: number;
  totalDays: number;
}

export interface Figure<T> {
  value: T | null;
  reason: AbstainReason | null;
  coverage: Coverage;
  /** The local days the figure rests on, oldest first. */
  days: string[];
}

export interface OfficeValue {
  totalMs: number;
  days: number;
  sessions: number;
  typicalBlockMs: number | null;
  longestBlockMs: number | null;
  months: Array<{ month: string; days: number; ms: number; sessions: number; coverage: Coverage }>;
}

export interface HomeValue {
  totalMs: number;
  perMeasuredDayMs: number | null;
  months: Array<{ month: string; ms: number }>;
}

export type StayFigure = Figure<{ nights: number | null; presenceMs: number }> & {
  stayId: string;
  name: string;
  fromDay: string;
  untilDay: string;
};

export type HotelsFigure = Figure<{
  stays: number;
  nights: number;
  nightsKnown: boolean;
  presenceMs: number;
}> & { stays: StayFigure[] };

export interface CustomersValue {
  totalMs: number;
  customers: Array<{ name: string; ms: number; days: number; sessions: number }>;
}

export interface BudgetValue {
  totalMs: number;
  business: number;
  private: number;
  mixed: number;
  unknown: number;
  purposes: Array<{ key: string; label: string | null; ms: number }>;
}

export type TripPrivateFigure = Figure<{ privateMs: number; totalMs: number }> & {
  trips: Array<Figure<{ privateMs: number; totalMs: number }> & { tripId: string; name: string }>;
};

export interface Habit {
  listId: string;
  name: string;
  visits: number;
  hoursMs: number | null;
  hoursReason: AbstainReason | null;
  favourites: Array<{ placeId: string; name: string; visits: number; ms: number | null }>;
  revisitDays: number | null;
  coverage: Coverage;
  days: string[];
}

export interface CommuteValue {
  commuteMs: number;
  officeMs: number;
  legs: number;
  minutesPerOfficeHour: number | null;
}

export interface RecoveryGap extends Figure<{ homeMs: number }> {
  afterTripId: string;
  afterName: string;
  beforeTripId: string;
  beforeName: string;
  fromDay: string;
  untilDay: string;
  gapDays: number;
}

export interface DailyEntry {
  day: string;
  homeMs: number | null;
  officeMs: number | null;
  measuredMs: number | null;
  reason: AbstainReason | null;
}

export interface TimeAtPlacesStats {
  year: number | "all";
  from: string | null;
  until: string | null;
  ruleVersion: number;
  freshness: {
    builtAt: string | null;
    pendingDays: number;
    totalDays: number;
    ruleVersion: number | null;
    currentRuleVersion: number;
    truncated: boolean;
  };
  coverage: Coverage;
  office: Figure<OfficeValue>;
  home: Figure<HomeValue>;
  hotels: HotelsFigure;
  customers: Figure<CustomersValue>;
  budget: Figure<BudgetValue>;
  tripPrivate: TripPrivateFigure;
  habits: Habit[];
  commute: Figure<CommuteValue>;
  recovery: { gaps: RecoveryGap[]; medianGapDays: number | null };
  /** One entry per day of the period; null values carry a reason. */
  daily: DailyEntry[];
}

export const timeAtPlacesApi = {
  stats: async (year: number | "all"): Promise<TimeAtPlacesStats> =>
    (await api.get<TimeAtPlacesStats>("/time-at-places/stats", { params: { year } })).data,
  years: async (): Promise<Array<{ year: number; count: number }>> =>
    (await api.get<{ years: Array<{ year: number; count: number }> }>("/time-at-places/years")).data
      .years,
  rebuild: async (): Promise<{ queued: true; pendingDays: number }> =>
    (await api.post<{ queued: true; pendingDays: number }>("/time-at-places/rebuild")).data,
};

/** Hours with one decimal, in the UI's locale ("12,5"). */
export function hoursText(ms: number, locale: string): string {
  return new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
    minimumFractionDigits: 0,
  }).format(ms / 3_600_000);
}
