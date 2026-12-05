import { prisma } from "../../db";
import { classifyStay } from "../../shared/lodgingCounting";
import { resolveStayTiming, stayNamesExactDays } from "../../shared/lodgingTiming";
import { classifyVisit, visitCountsForYear } from "../../shared/placeCounting";
import { CUSTOM_PREFIX } from "../../shared/purposeCatalogue";
import { now as clockNow, todayIn } from "../../shared/time/clock";
import { localDay } from "../../shared/time/instant";
import { fromDbDate, toDbDate } from "../../shared/time/localDate";
import { profileZoneOf } from "../../shared/time/profileZone";
import { isValidZone } from "../../shared/time/zonedParts";
import { distanceM, TIME_AT_PLACES_RULE_VERSION } from "../../shared/timeAtPlaces";
import { TIME_AT_PLACES_BIT } from "../travtrack/dirtyDays";
import { listPlaces } from "../travtrack/places/places";
import { privacyCirclesFor } from "../travtrack/privacyCircles";
import { tripsIn } from "./candidates";
import {
  budgetFigure,
  commuteFigure,
  coverageOf,
  customersFigure,
  dailyFigure,
  daysOf,
  habitsFigure,
  homeFigure,
  hotelsFigure,
  officeFigure,
  recoveryFigure,
  tripPrivateFigure,
  type DayRow,
  type HabitList,
  type Period,
  type StayInput,
  type TripInput,
} from "./figures";

/**
 * `GET /time-at-places/stats` (spec 2026-11-29): one cheap read of the stored
 * day totals plus the entries the figures name. Nothing is derived here that
 * the rebuild did not store; `freshness` says how current the rows are.
 */

export type YearParam = number | "all";

async function dayRows(userId: string, from: string, until: string): Promise<Map<string, DayRow>> {
  const rows = await prisma.timeAtPlaceDay.findMany({
    where: { userId, day: { gte: toDbDate(from), lte: toDbDate(until) } },
    orderBy: { day: "asc" },
  });
  return new Map(
    rows.map((r) => [
      fromDbDate(r.day),
      {
        day: fromDbDate(r.day),
        coveredMs: r.coveredMs,
        totals: (r.totals ?? {}) as Record<string, number>,
        sessionIds: (r.sessionIds ?? {}) as Record<string, string[]>,
      },
    ])
  );
}

async function firstDay(userId: string): Promise<string | null> {
  const row = await prisma.timeAtPlaceDay.findFirst({
    where: { userId },
    orderBy: { day: "asc" },
    select: { day: true },
  });
  return row ? fromDbDate(row.day) : null;
}

export async function freshnessOf(userId: string) {
  const [latest, pending, state] = await Promise.all([
    prisma.timeAtPlaceDay.aggregate({ where: { userId }, _max: { builtAt: true } }),
    prisma.$queryRaw<{ n: bigint; total: bigint }[]>`
      SELECT count(*) FILTER (WHERE (done & ${TIME_AT_PLACES_BIT}) = 0)::bigint AS n,
             count(*)::bigint AS total
        FROM travtrack_dirty_days WHERE user_id = ${userId}`,
    prisma.timeAtPlaceState.findUnique({ where: { userId } }),
  ]);
  return {
    builtAt: latest._max.builtAt?.toISOString() ?? null,
    pendingDays: Number(pending[0]?.n ?? 0),
    totalDays: Number(pending[0]?.total ?? 0),
    ruleVersion: state?.ruleVersion ?? null,
    currentRuleVersion: TIME_AT_PLACES_RULE_VERSION,
    truncated: state?.lastErrorKind === "read",
  };
}

async function staysIn(userId: string, from: string, until: string): Promise<StayInput[]> {
  const rows = await prisma.lodgingStay.findMany({
    where: {
      userId,
      status: { not: "cancelled" },
      checkOutDate: { gte: toDbDate(from), lte: toDbDate(until) },
    },
    select: {
      id: true,
      status: true,
      checkIn: true,
      checkOut: true,
      stayZone: true,
      checkInDate: true,
      checkOutDate: true,
      datePrecision: true,
      nights: true,
      lodging: { select: { name: true } },
    },
    orderBy: { checkOutDate: "asc" },
  });
  return rows.flatMap((s) => {
    // The lodging counting rule: a stay counts once its check-out is past; exact days only.
    if (!s.checkInDate || !s.checkOutDate || !stayNamesExactDays(s)) return [];
    if (classifyStay(s) !== "visited") return [];
    const timing = resolveStayTiming(s);
    return [
      {
        id: s.id,
        name: s.lodging.name,
        fromDay: fromDbDate(s.checkInDate),
        untilDay: fromDbDate(s.checkOutDate),
        nights: timing.nightsKnown ? timing.nights : null,
      },
    ];
  });
}

async function tripInputs(userId: string, zone: string): Promise<TripInput[]> {
  const trips = await tripsIn(userId, null);
  return trips.map((t) => ({
    id: t.id,
    name: t.name,
    category: t.category,
    fromDay: localDay(new Date(t.fromMs), zone),
    untilDay: localDay(new Date(t.untilMs - 1), zone),
  }));
}

async function purposeLabels(userId: string): Promise<Map<string, string>> {
  const custom = await prisma.customPurpose.findMany({
    where: { userId },
    select: { id: true, name: true },
  });
  return new Map(custom.map((c) => [`${CUSTOM_PREFIX}${c.id}`, c.name]));
}

async function habitLists(userId: string, from: string, until: string, year: YearParam) {
  const lists = await prisma.placeList.findMany({
    where: { userId, brandRules: { some: {} } },
    select: {
      id: true,
      name: true,
      entries: { select: { place: { select: { id: true, name: true } } } },
    },
  });
  const out: HabitList[] = [];
  const now = clockNow();
  for (const l of lists) {
    const placeIds = l.entries.map((e) => e.place.id);
    const visits = await prisma.placeVisit.findMany({
      where: { userId, placeId: { in: placeIds } },
      select: { placeId: true, visitedAt: true, visitedAtUtc: true, visitedZone: true },
    });
    const counted = visits.filter((v) =>
      year === "all" ? classifyVisit(v, now) === "visited" : visitCountsForYear(v, year, now)
    );
    out.push({
      listId: l.id,
      name: l.name,
      places: l.entries.map((e) => ({ placeId: e.place.id, name: e.place.name })),
      visits: counted.flatMap((v) => {
        const day =
          v.visitedAtUtc && v.visitedZone && isValidZone(v.visitedZone)
            ? localDay(v.visitedAtUtc, v.visitedZone)
            : (v.visitedAt?.toISOString().slice(0, 10) ?? null);
        if (day && (day < from || day > until) && year !== "all") return [];
        return [{ placeId: v.placeId, day }];
      }),
    });
  }
  return out;
}

export async function timeAtPlacesYears(userId: string) {
  const rows = await prisma.$queryRaw<{ year: number; n: bigint }[]>`
    SELECT extract(year FROM day)::int AS year, count(*)::bigint AS n
      FROM time_at_place_days WHERE user_id = ${userId}
     GROUP BY 1 ORDER BY 1 DESC`;
  return { years: rows.map((r) => ({ year: r.year, count: Number(r.n) })) };
}

export async function timeAtPlacesStats(userId: string, year: YearParam) {
  const { zone } = await profileZoneOf(userId);
  const today = todayIn(zone);
  const start = await firstDay(userId);
  const yearFrom = year === "all" ? (start ?? today) : `${year}-01-01`;
  const yearUntil = year === "all" ? today : `${year}-12-31`;
  const from = start && start > yearFrom ? start : yearFrom;
  const until = yearUntil < today ? yearUntil : today;
  const days = from <= until ? daysOf(from, until) : [];
  const [rows, placesAnswer, circles, stays, trips, labels, lists, freshness] = await Promise.all([
    days.length ? dayRows(userId, from, until) : Promise.resolve(new Map<string, DayRow>()),
    listPlaces(userId),
    privacyCirclesFor(userId, clockNow().getTime()),
    days.length ? staysIn(userId, from, until) : Promise.resolve([]),
    tripInputs(userId, zone),
    purposeLabels(userId),
    habitLists(userId, from, until, year),
    freshnessOf(userId),
  ]);
  const p: Period = { days, rows };
  const places = placesAnswer.places;
  const inZone = (cat: string) =>
    places.some(
      (pl) =>
        pl.category === cat &&
        pl.lat !== null &&
        pl.lon !== null &&
        circles.some((c) => distanceM(c, { lat: pl.lat!, lon: pl.lon! }) <= c.radiusM)
    );
  const has = (cat: string) => places.some((pl) => pl.category === cat && pl.lat !== null);
  const periodTrips = trips.filter((t) => t.untilDay >= from && t.fromDay <= until);
  return {
    year,
    from: days.length ? from : null,
    until: days.length ? until : null,
    ruleVersion: TIME_AT_PLACES_RULE_VERSION,
    freshness,
    coverage: coverageOf(rows, days),
    office: officeFigure(p, has("office"), inZone("office")),
    home: homeFigure(p, has("home"), inZone("home")),
    hotels: hotelsFigure(p, stays),
    customers: customersFigure(p, has("customer")),
    budget: budgetFigure(p, labels),
    tripPrivate: tripPrivateFigure(p, periodTrips),
    habits: habitsFigure(p, lists),
    commute: commuteFigure(p, has("home"), has("office")),
    recovery: recoveryFigure(p, periodTrips, today),
    daily: dailyFigure(
      p,
      { has: has("home"), inZone: inZone("home") },
      { has: has("office"), inZone: inZone("office") }
    ),
  };
}
