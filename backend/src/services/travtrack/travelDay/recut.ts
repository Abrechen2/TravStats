import { createHash } from "crypto";
import { prisma } from "../../../db";
import { AppError } from "../../../middleware/errorHandler";
import {
  DAY_MS,
  dayWindows,
  shiftDate,
  type DayRules,
  type DayWindow,
} from "../../../shared/time/travelDay";
import { markTravTrackDaysDirty } from "../dirtyDays";
import { takeTravTrackLock } from "../lock";
import { dayRulesOf, loadTimeline, sliceTimeline } from "./timeline";

/**
 * The per-trip re-cut (ADR 0004 §8, owner decision 3): a trip dated before the account's cutover
 * keeps the home-zone days it was recorded under, unless its owner chooses to see it in travel
 * time. The choice is a `day_rule_spans` row (`kind = 'recut'`), never a flag on the trip: applying
 * inserts it, undoing deletes it, and the projections re-derive from the evidence either way.
 *
 * A preview writes nothing and carries a `fingerprint` of what it read; an apply with another
 * fingerprint is refused (`RECUT_STALE`) because the user confirmed a diff that no longer holds.
 */

export const MAX_RECUT_DATES = 200;

export interface RecutDay {
  date: string;
  old: { zone: string; windows: DayWindow[]; points: number };
  next: { zone: string; windows: DayWindow[]; points: number };
  /** An override the user set on this date, which will meet a different window. */
  overrideKept: boolean;
}

export interface RecutPreview {
  tripId: string;
  /** The span the `recut` row would cover, `[fromAt, untilAt)`. */
  fromAt: string;
  untilAt: string;
  days: RecutDay[];
  /** Dates whose windows change; 0 = nothing to apply. */
  changed: number;
  /** TravTrack country days now stored for the span (they are re-derived under the new cut). */
  travtrackCountryDays: number;
  /** Dawarich country-day rows in the span: positions were discarded, so they stay UTC (owner decision 6). */
  dawarichRowsStayUtc: number;
  fingerprint: string;
}

type TripSpan = {
  id: string;
  startDate: Date | null;
  endDate: Date | null;
  startDay: Date | null;
  endDay: Date | null;
};

const dayOf = (day: Date | null, anchor: Date | null): string | null =>
  (day ?? anchor)?.toISOString().slice(0, 10) ?? null;

const sameWindows = (a: readonly DayWindow[], b: readonly DayWindow[]): boolean =>
  a.length === b.length &&
  a.every((w, i) => w.fromAt === b[i].fromAt && w.untilAt === b[i].untilAt && w.zone === b[i].zone);

const countPoints = async (userId: string, windows: readonly DayWindow[]): Promise<number> => {
  let total = 0;
  for (const w of windows) {
    total += await prisma.travTrackPoint.count({
      where: { userId, t: { gte: new Date(w.fromAt), lt: new Date(w.untilAt) } },
    });
  }
  return total;
};

/** What the preview read, hashed: rule spans, the span's dirty-day versions and its entries' edits. */
async function fingerprintOf(userId: string, tripId: string, from: Date, until: Date) {
  const lo = new Date(from.getTime() - 9 * DAY_MS);
  const hi = new Date(until.getTime() + DAY_MS);
  const [spans, dirty, trip, flights, stays, stops] = await Promise.all([
    prisma.dayRuleSpan.findMany({
      where: { userId },
      orderBy: [{ fromAt: "asc" }, { id: "asc" }],
      select: { id: true, kind: true, fromAt: true, untilAt: true },
    }),
    prisma.travTrackDirtyDay.findMany({
      where: { userId, day: { gte: lo, lte: hi } },
      orderBy: { day: "asc" },
      select: { day: true, version: true },
    }),
    prisma.trip.findFirst({ where: { id: tripId, userId }, select: { updatedAt: true } }),
    prisma.flight.aggregate({
      where: { userId, departureTime: { gte: lo, lt: hi } },
      _max: { updatedAt: true },
      _count: true,
    }),
    prisma.lodgingStay.aggregate({
      where: { userId, checkIn: { gte: lo, lt: hi } },
      _max: { updatedAt: true },
      _count: true,
    }),
    prisma.cruiseStop.aggregate({
      where: { cruise: { userId }, date: { gte: lo, lt: hi } },
      _max: { updatedAt: true },
      _count: true,
    }),
  ]);
  const text = JSON.stringify([
    spans.map((s) => [s.id, s.kind, s.fromAt, s.untilAt]),
    dirty.map((d) => [d.day, String(d.version)]),
    trip?.updatedAt,
    [flights._count, flights._max.updatedAt],
    [stays._count, stays._max.updatedAt],
    [stops._count, stops._max.updatedAt],
  ]);
  return createHash("sha256").update(text).digest("hex").slice(0, 32);
}

async function loadTrip(userId: string, tripId: string): Promise<TripSpan> {
  // The trip's owner only: the day rule is the owner's own decision about the owner's own track.
  // A recipient of a shared trip is told the trip does not exist, and the span never travels
  // through sharing (`day_rule_spans` has no `share_key`).
  const trip = await prisma.trip.findFirst({
    where: { id: tripId, userId },
    select: { id: true, startDate: true, endDate: true, startDay: true, endDay: true },
  });
  if (!trip) throw new AppError("Trip not found", 404, "TRIP_NOT_FOUND");
  return trip;
}

/** The diff the user is asked to confirm. Writes nothing. */
export async function previewRecut(userId: string, tripId: string): Promise<RecutPreview> {
  const trip = await loadTrip(userId, tripId);
  const first = dayOf(trip.startDay, trip.startDate);
  const last = dayOf(trip.endDay, trip.endDate);
  if (!first || !last || last < first) {
    throw new AppError("The trip has no days to re-cut", 409, "RECUT_NO_SPAN");
  }
  const rules = await dayRulesOf(userId);
  if (!rules.cutoverAt) {
    throw new AppError("The account already counts in travel days", 409, "RECUT_NOT_APPLICABLE");
  }
  const cutoverMs = Date.parse(rules.cutoverAt);
  const dates: string[] = [];
  for (let d = shiftDate(first, -1); d <= shiftDate(last, 1); d = shiftDate(d, 1)) dates.push(d);
  if (dates.length > MAX_RECUT_DATES) {
    throw new AppError("The trip is too long to re-cut in one step", 409, "RECUT_TOO_LONG");
  }

  // Old windows under the rules in force; the span itself is the legacy edge of the trip's days.
  const bandFrom = Date.parse(`${dates[0]}T00:00:00Z`) - 14 * 3_600_000;
  const bandUntil = Date.parse(`${dates[dates.length - 1]}T00:00:00Z`) + DAY_MS + 12 * 3_600_000;
  const oldTimeline = await loadTimeline(userId, bandFrom, bandUntil, rules);
  const edge = (date: string, which: "from" | "until") => {
    const w = dayWindows(date, sliceTimeline(oldTimeline, bandFrom, bandUntil), rules).windows;
    if (w.length === 0) return null;
    return which === "from" ? Date.parse(w[0].fromAt) : Date.parse(w[w.length - 1].untilAt);
  };
  const fromMs = edge(first, "from");
  const untilRaw = edge(last, "until");
  if (fromMs === null || untilRaw === null) {
    throw new AppError("The trip's days have no windows", 409, "RECUT_NO_SPAN");
  }
  const untilMs = Math.min(untilRaw, cutoverMs);
  if (fromMs >= cutoverMs || untilMs <= fromMs) {
    // Offered only for a trip that starts before the cutover (§8).
    throw new AppError("The trip is already counted in travel days", 409, "RECUT_NOT_APPLICABLE");
  }

  const hypothetical: DayRules = {
    ...rules,
    recuts: [
      ...(rules.recuts ?? []),
      { fromAt: new Date(fromMs).toISOString(), untilAt: new Date(untilMs).toISOString() },
    ],
  };
  const newTimeline = await loadTimeline(userId, bandFrom, bandUntil, hypothetical);
  const overrides = new Set(
    (
      await prisma.travTrackDaySource.findMany({
        where: {
          userId,
          day: { in: dates.map((d) => new Date(`${d}T00:00:00Z`)) },
          OR: [{ overrideSource: { not: null } }, { outlierDecision: { not: null } }],
        },
        select: { day: true },
      })
    ).map((r) => r.day.toISOString().slice(0, 10))
  );

  const days: RecutDay[] = [];
  let changed = 0;
  for (const date of dates) {
    const old = dayWindows(date, sliceTimeline(oldTimeline, bandFrom, bandUntil), rules);
    const next = dayWindows(date, sliceTimeline(newTimeline, bandFrom, bandUntil), hypothetical);
    const differs = !sameWindows(old.windows, next.windows);
    if (differs) changed += 1;
    // The neighbours of the trip's days are listed only where they move too.
    if (!differs && (date < first || date > last)) continue;
    days.push({
      date,
      old: {
        zone: old.windows[0]?.zone ?? "",
        windows: old.windows,
        points: differs ? await countPoints(userId, old.windows) : 0,
      },
      next: {
        zone: next.windows[0]?.zone ?? "",
        windows: next.windows,
        points: differs ? await countPoints(userId, next.windows) : 0,
      },
      overrideKept: differs && overrides.has(date),
    });
  }

  const fromAt = new Date(fromMs);
  const untilAt = new Date(untilMs);
  const spanDays = { gte: new Date(fromMs - DAY_MS), lt: new Date(untilMs + DAY_MS) };
  const [travtrackCountryDays, dawarichRowsStayUtc, fingerprint] = await Promise.all([
    prisma.countryDay.count({
      where: { userId, source: { in: ["travtrack", "travtrack-inferred"] }, date: spanDays },
    }),
    prisma.countryDay.count({
      where: { userId, source: { notIn: ["travtrack", "travtrack-inferred"] }, date: spanDays },
    }),
    fingerprintOf(userId, tripId, fromAt, untilAt),
  ]);
  return {
    tripId,
    fromAt: fromAt.toISOString(),
    untilAt: untilAt.toISOString(),
    days,
    changed,
    travtrackCountryDays,
    dawarichRowsStayUtc,
    fingerprint,
  };
}

const dirtyDaysOf = (fromMs: number, untilMs: number): string[] => {
  const out: string[] = [];
  const first = new Date(fromMs - DAY_MS).toISOString().slice(0, 10);
  const last = new Date(untilMs + DAY_MS).toISOString().slice(0, 10);
  for (let d = first; d <= last; d = shiftDate(d, 1)) out.push(d);
  return out;
};

export type ApplyOutcome = { applied: true; changed: number } | { applied: false; changed: 0 };

/** Inserts the `recut` span the confirmed preview described; refuses a stale one. */
export async function applyRecut(
  userId: string,
  tripId: string,
  fingerprint: string
): Promise<ApplyOutcome> {
  return prisma.$transaction(
    async (tx) => {
      await takeTravTrackLock(tx, userId);
      const preview = await previewRecut(userId, tripId);
      if (preview.fingerprint !== fingerprint) {
        throw new AppError(
          "What the preview showed has changed; look at it again",
          409,
          "RECUT_STALE"
        );
      }
      if (preview.changed === 0) return { applied: false as const, changed: 0 as const };
      const fromAt = new Date(preview.fromAt);
      const untilAt = new Date(preview.untilAt);
      await tx.dayRuleSpan.create({
        data: { userId, kind: "recut", fromAt, untilAt, tripId },
      });
      await markTravTrackDaysDirty(tx, userId, dirtyDaysOf(fromAt.getTime(), untilAt.getTime()));
      return { applied: true as const, changed: preview.changed };
    },
    { timeout: 60_000 }
  );
}

/** Deletes the trip's re-cut span(s) and re-derives their days. A deleted trip's span stays undoable. */
export async function undoRecut(userId: string, tripId: string): Promise<{ removed: number }> {
  return prisma.$transaction(async (tx) => {
    await takeTravTrackLock(tx, userId);
    const spans = await tx.dayRuleSpan.findMany({
      where: { userId, kind: "recut", tripId },
      select: { id: true, fromAt: true, untilAt: true },
    });
    if (spans.length === 0) {
      throw new AppError("No re-cut is applied to this trip", 404, "RECUT_NOT_FOUND");
    }
    await tx.dayRuleSpan.deleteMany({ where: { id: { in: spans.map((s) => s.id) }, userId } });
    for (const s of spans) {
      if (s.untilAt) {
        await markTravTrackDaysDirty(
          tx,
          userId,
          dirtyDaysOf(s.fromAt.getTime(), s.untilAt.getTime())
        );
      }
    }
    return { removed: spans.length };
  });
}
