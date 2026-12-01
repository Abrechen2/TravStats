import {
  abstainReason,
  addDays,
  dayIsMeasured,
  medianOf,
  OFFICE_DAY_MIN_MS,
  type AbstainReason,
  type Coverage,
} from "../../shared/timeAtPlaces";

/**
 * The statistics of time at places, computed from the stored local-day totals
 * (spec 2026-11-29). Pure: the read in `stats.ts` hands in the rows. Every
 * figure carries its coverage and the days it rests on, and abstains (null +
 * reason) where the days were not measured — never 0.
 */

export type DayRow = {
  day: string;
  coveredMs: number;
  totals: Record<string, number>;
  sessionIds: Record<string, string[]>;
};

export type Figure<T> = {
  value: T | null;
  reason: AbstainReason | null;
  coverage: Coverage;
  /** The days the figure rests on, oldest first — each links to its day view. */
  days: string[];
};

/** Every calendar day of `[from, until]`. */
export function daysOf(from: string, until: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= until; d = addDays(d, 1)) out.push(d);
  return out;
}

export function coverageOf(rows: ReadonlyMap<string, DayRow>, days: readonly string[]): Coverage {
  return {
    measuredDays: days.filter((d) => dayIsMeasured(rows.get(d)?.coveredMs ?? 0)).length,
    totalDays: days.length,
  };
}

const sumKey = (rows: Iterable<DayRow>, key: string) => {
  let ms = 0;
  for (const r of rows) ms += r.totals[key] ?? 0;
  return ms;
};

const idsOf = (rows: Iterable<DayRow>, key: string) => {
  const ids = new Set<string>();
  for (const r of rows) for (const id of r.sessionIds[key] ?? []) ids.add(id);
  return ids;
};

const daysWith = (rows: Iterable<DayRow>, key: string, minMs = 1) =>
  [...rows].filter((r) => (r.totals[key] ?? 0) >= minMs).map((r) => r.day);

function figure<T>(
  value: () => T,
  coverage: Coverage,
  days: string[],
  forced: AbstainReason | null = null
): Figure<T> {
  const reason = forced ?? abstainReason(coverage);
  return { value: reason ? null : value(), reason, coverage, days };
}

const monthOf = (day: string) => day.slice(0, 7);

function byMonth(rows: readonly DayRow[]) {
  const months = new Map<string, DayRow[]>();
  for (const r of rows) {
    const list = months.get(monthOf(r.day));
    if (list) list.push(r);
    else months.set(monthOf(r.day), [r]);
  }
  return [...months.entries()].sort(([a], [b]) => a.localeCompare(b));
}

export type Period = { days: string[]; rows: Map<string, DayRow> };

/**
 * The days of an entry that lie in the period: a stay or trip across the year's
 * edge is measured on its part inside the year, the only part whose rows were read.
 */
function clipToPeriod(p: Period, from: string, until: string): string[] {
  if (p.days.length === 0) return [];
  const lo = from > p.days[0] ? from : p.days[0];
  const hi = until < p.days[p.days.length - 1] ? until : p.days[p.days.length - 1];
  return lo <= hi ? daysOf(lo, hi) : [];
}

const inPeriod = (p: Period) => p.days.flatMap((d) => (p.rows.has(d) ? [p.rows.get(d)!] : []));

export function officeFigure(p: Period, hasOffice: boolean, inZone: boolean) {
  const rows = inPeriod(p);
  const officeDays = daysWith(rows, "cat:office", OFFICE_DAY_MIN_MS);
  const forced = !hasOffice ? "noPlace" : inZone ? "privacyZone" : null;
  return figure(
    () => {
      const blocks = rows.flatMap((r) =>
        r.totals["max:cat:office"] ? [r.totals["max:cat:office"]] : []
      );
      return {
        totalMs: sumKey(rows, "cat:office"),
        days: officeDays.length,
        sessions: idsOf(rows, "cat:office").size,
        typicalBlockMs: medianOf(blocks),
        longestBlockMs: blocks.length ? Math.max(...blocks) : null,
        months: byMonth(rows).map(([month, rs]) => ({
          month,
          days: daysWith(rs, "cat:office", OFFICE_DAY_MIN_MS).length,
          ms: sumKey(rs, "cat:office"),
          sessions: idsOf(rs, "cat:office").size,
          coverage: coverageOf(
            p.rows,
            p.days.filter((d) => monthOf(d) === month)
          ),
        })),
      };
    },
    coverageOf(p.rows, p.days),
    officeDays,
    forced
  );
}

export function homeFigure(p: Period, hasHome: boolean, inZone: boolean) {
  const rows = inPeriod(p);
  const cov = coverageOf(p.rows, p.days);
  const forced = !hasHome ? "noPlace" : inZone ? "privacyZone" : null;
  return figure(
    () => {
      const totalMs = sumKey(rows, "cat:home");
      return {
        totalMs,
        perMeasuredDayMs: cov.measuredDays ? Math.round(totalMs / cov.measuredDays) : null,
        months: byMonth(rows).map(([month, rs]) => ({ month, ms: sumKey(rs, "cat:home") })),
      };
    },
    cov,
    daysWith(rows, "cat:home"),
    forced
  );
}

export type StayInput = {
  id: string;
  name: string;
  fromDay: string;
  untilDay: string;
  nights: number | null;
};

export function hotelsFigure(p: Period, stays: readonly StayInput[]) {
  const perStay = stays.map((s) => {
    const days = clipToPeriod(p, s.fromDay, s.untilDay);
    const rows = days.flatMap((d) => (p.rows.has(d) ? [p.rows.get(d)!] : []));
    return {
      stayId: s.id,
      name: s.name,
      fromDay: s.fromDay,
      untilDay: s.untilDay,
      ...figure(
        () => ({ nights: s.nights, presenceMs: sumKey(rows, `stay:${s.id}`) }),
        coverageOf(p.rows, days),
        days
      ),
    };
  });
  const shown = perStay.filter((s) => s.value !== null);
  const allDays = [...new Set(perStay.flatMap((s) => s.days))].sort();
  return {
    stays: perStay,
    ...figure(
      () => ({
        stays: shown.length,
        nights: shown.reduce((n, s) => n + (s.value!.nights ?? 0), 0),
        nightsKnown: shown.every((s) => s.value!.nights !== null),
        presenceMs: shown.reduce((n, s) => n + s.value!.presenceMs, 0),
      }),
      stays.length ? coverageOf(p.rows, allDays) : { measuredDays: 0, totalDays: 0 },
      allDays,
      stays.length ? (shown.length ? null : "thinCoverage") : "noData"
    ),
  };
}

export function customersFigure(p: Period, hasCustomer: boolean) {
  const rows = inPeriod(p);
  const names = new Set<string>();
  for (const r of rows)
    for (const k of Object.keys(r.totals)) if (k.startsWith("customer:")) names.add(k.slice(9));
  return figure(
    () => ({
      totalMs: sumKey(rows, "cat:customer"),
      customers: [...names]
        .map((name) => ({
          name,
          ms: sumKey(rows, `customer:${name}`),
          days: daysWith(rows, `customer:${name}`).length,
          sessions: idsOf(rows, `customer:${name}`).size,
        }))
        .sort((a, b) => b.ms - a.ms),
    }),
    coverageOf(p.rows, p.days),
    daysWith(rows, "cat:customer"),
    hasCustomer ? null : "noPlace"
  );
}

export function budgetFigure(p: Period, labels: ReadonlyMap<string, string>) {
  const rows = inPeriod(p);
  const keys = new Set<string>();
  for (const r of rows)
    for (const k of Object.keys(r.totals)) if (k.startsWith("purposeKey:")) keys.add(k.slice(11));
  return figure(
    () => ({
      totalMs: sumKey(rows, "all"),
      business: sumKey(rows, "purpose:business"),
      private: sumKey(rows, "purpose:private"),
      mixed: sumKey(rows, "purpose:mixed"),
      unknown: sumKey(rows, "purpose:unknown"),
      purposes: [...keys]
        .map((key) => ({
          key,
          label: labels.get(key) ?? null,
          ms: sumKey(rows, `purposeKey:${key}`),
        }))
        .sort((a, b) => b.ms - a.ms),
    }),
    coverageOf(p.rows, p.days),
    daysWith(rows, "all")
  );
}

export type TripInput = {
  id: string;
  name: string;
  fromDay: string;
  untilDay: string;
  category: string | null;
};

export function tripPrivateFigure(p: Period, trips: readonly TripInput[]) {
  const business = trips.filter((t) => t.category === "business");
  const perTrip = business.map((t) => {
    const days = clipToPeriod(p, t.fromDay, t.untilDay);
    const rows = days.flatMap((d) => (p.rows.has(d) ? [p.rows.get(d)!] : []));
    return {
      tripId: t.id,
      name: t.name,
      ...figure(
        () => ({
          privateMs: sumKey(rows, `tripPrivate:${t.id}`),
          totalMs: sumKey(rows, `trip:${t.id}`),
        }),
        coverageOf(p.rows, days),
        days
      ),
    };
  });
  const allDays = [...new Set(perTrip.flatMap((t) => t.days))].sort();
  const shown = perTrip.filter((t) => t.value !== null);
  return {
    trips: perTrip,
    ...figure(
      () => ({
        privateMs: shown.reduce((n, t) => n + t.value!.privateMs, 0),
        totalMs: shown.reduce((n, t) => n + t.value!.totalMs, 0),
      }),
      coverageOf(p.rows, allDays),
      allDays,
      business.length ? (shown.length ? null : "thinCoverage") : "noData"
    ),
  };
}

export type HabitList = {
  listId: string;
  name: string;
  places: Array<{ placeId: string; name: string }>;
  /** Counted visits of the period: `[placeId, local day | null]`. */
  visits: Array<{ placeId: string; day: string | null }>;
};

export function habitsFigure(p: Period, lists: readonly HabitList[]) {
  const rows = inPeriod(p);
  const cov = coverageOf(p.rows, p.days);
  const timeReason = abstainReason(cov);
  return lists.map((l) => {
    const counts = new Map<string, number>();
    for (const v of l.visits) counts.set(v.placeId, (counts.get(v.placeId) ?? 0) + 1);
    const msOf = (id: string) => sumKey(rows, `place:${id}`);
    const dated = [...new Set(l.visits.flatMap((v) => (v.day ? [v.day] : [])))].sort();
    const gaps = dated.slice(1).map((d, i) => (Date.parse(d) - Date.parse(dated[i])) / 86_400_000);
    return {
      listId: l.listId,
      name: l.name,
      visits: l.visits.length,
      hoursMs: timeReason ? null : l.places.reduce((n, pl) => n + msOf(pl.placeId), 0),
      hoursReason: timeReason,
      favourites: l.places
        .map((pl) => ({
          placeId: pl.placeId,
          name: pl.name,
          visits: counts.get(pl.placeId) ?? 0,
          ms: timeReason ? null : msOf(pl.placeId),
        }))
        .filter((f) => f.visits > 0)
        .sort((a, b) => b.visits - a.visits)
        .slice(0, 3),
      revisitDays: medianOf(gaps),
      coverage: cov,
      days: l.places.flatMap((pl) => daysWith(rows, `place:${pl.placeId}`)).sort(),
    };
  });
}

export function commuteFigure(p: Period, hasHome: boolean, hasOffice: boolean) {
  const rows = inPeriod(p);
  return figure(
    () => {
      const commuteMs = sumKey(rows, "commute:homeOffice");
      const officeMs = sumKey(rows, "cat:office");
      return {
        commuteMs,
        officeMs,
        legs: idsOf(rows, "commute:homeOffice").size,
        minutesPerOfficeHour:
          officeMs > 0 ? Number(((commuteMs / officeMs) * 60).toFixed(1)) : null,
      };
    },
    coverageOf(p.rows, p.days),
    daysWith(rows, "commute:homeOffice"),
    hasHome && hasOffice ? null : "noPlace"
  );
}

export function recoveryFigure(p: Period, trips: readonly TripInput[], today: string) {
  const done = [...trips]
    .filter((t) => t.untilDay < today)
    .sort((a, b) => a.fromDay.localeCompare(b.fromDay));
  const gaps = done.slice(1).flatMap((next, i) => {
    const prev = done[i];
    const fromDay = addDays(prev.untilDay, 1);
    const untilDay = addDays(next.fromDay, -1);
    if (untilDay < fromDay) return [];
    if (!p.days.includes(fromDay) && !p.days.includes(untilDay)) return [];
    const days = daysOf(fromDay, untilDay);
    const rows = days.flatMap((d) => (p.rows.has(d) ? [p.rows.get(d)!] : []));
    return [
      {
        afterTripId: prev.id,
        afterName: prev.name,
        beforeTripId: next.id,
        beforeName: next.name,
        fromDay,
        untilDay,
        gapDays: days.length,
        ...figure(() => ({ homeMs: sumKey(rows, "cat:home") }), coverageOf(p.rows, days), days),
      },
    ];
  });
  return {
    gaps,
    medianGapDays: medianOf(gaps.map((g) => g.gapDays)),
  };
}

export type DailyEntry = {
  day: string;
  homeMs: number | null;
  officeMs: number | null;
  measuredMs: number | null;
  reason: AbstainReason | null;
};

/**
 * One entry per day of the period, for the calendar heatmap. A day that was not
 * measured well enough, or whose place is missing or hidden by a privacy zone,
 * carries null instead of 0 and says why.
 */
export function dailyFigure(
  p: Period,
  home: { has: boolean; inZone: boolean },
  office: { has: boolean; inZone: boolean }
): DailyEntry[] {
  const missing = (o: { has: boolean; inZone: boolean }): AbstainReason | null =>
    !o.has ? "noPlace" : o.inZone ? "privacyZone" : null;
  const homeWhy = missing(home);
  const officeWhy = missing(office);
  return p.days.map((day) => {
    const row = p.rows.get(day);
    if (!row || !dayIsMeasured(row.coveredMs)) {
      return { day, homeMs: null, officeMs: null, measuredMs: null, reason: "noData" };
    }
    return {
      day,
      homeMs: homeWhy ? null : (row.totals["cat:home"] ?? 0),
      officeMs: officeWhy ? null : (row.totals["cat:office"] ?? 0),
      measuredMs: row.coveredMs,
      reason: homeWhy && officeWhy ? homeWhy : null,
    };
  });
}
