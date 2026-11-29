import { prisma } from "../../db";
import { PLACE_RADIUS_DEFAULT_M } from "../../schemas/travtrackPlaces";
import { fromDbDate } from "../../shared/time/localDate";
import { isValidZone } from "../../shared/time/zonedParts";
import { zoneOf } from "../../shared/time/zoneOf";
import {
  addDays,
  localDayStartMs,
  type Candidates,
  type FixedPlaceCandidate,
  type Span,
  type TripCandidate,
} from "../../shared/timeAtPlaces";
import { foldContextFor, HOME_ID, lodgingsIn, toFixedPlace } from "../travtrack/places/places";
import { insideWindow, type FixedPlaceWindow } from "../travtrack/places/window";

/**
 * Everything a session over `window` may belong to (spec 2026-11-29-time-at-places,
 * attribution): the owner's named stops, place visits with a real instant, the
 * lodging stays (always, independent of the day view's fold switch), the fixed
 * places with home as valid on `day`, and the trips for the purpose default.
 */

const big = (ms: number) => BigInt(Math.round(ms));

async function corrections(userId: string, w: Span) {
  const rows = await prisma.travTrackStopPlace.findMany({
    where: { userId, fromMs: { lt: big(w.untilMs) }, untilMs: { gt: big(w.fromMs) } },
    select: { fromMs: true, untilMs: true, name: true },
  });
  return rows.map((r) => ({ fromMs: Number(r.fromMs), untilMs: Number(r.untilMs), label: r.name }));
}

async function visits(userId: string, w: Span) {
  // Only a visit with a real instant can be matched in time; a day-only or undated visit cannot.
  const rows = await prisma.placeVisit.findMany({
    where: {
      userId,
      visitedAtUtc: { gte: new Date(w.fromMs), lt: new Date(w.untilMs) },
      // `NOT {precision: day}` would also drop NULL (SQL three-valued logic): spell both out.
      OR: [{ visitedPrecision: null }, { visitedPrecision: { not: "day" } }],
    },
    select: {
      id: true,
      placeId: true,
      visitedAtUtc: true,
      purpose: true,
      purposeKey: true,
      place: { select: { name: true, lat: true, lon: true } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    placeId: r.placeId,
    atMs: r.visitedAtUtc!.getTime(),
    lat: r.place.lat,
    lon: r.place.lon,
    name: r.place.name,
    purpose: r.purpose,
    purposeKey: r.purposeKey,
  }));
}

async function stays(userId: string, w: Span) {
  const settings = await prisma.travTrackPlaceSettings.findUnique({ where: { userId } });
  const radiusM = settings?.lodgingRadiusM ?? PLACE_RADIUS_DEFAULT_M;
  const folded = await lodgingsIn(userId, w, radiusM);
  if (folded.length === 0) return [];
  const purposes = await prisma.lodgingStay.findMany({
    where: { userId, id: { in: folded.map((f) => f.stayId) } },
    select: { id: true, purpose: true, purposeKey: true },
  });
  const byId = new Map(purposes.map((p) => [p.id, p]));
  return folded.map((f) => ({
    ...f,
    purpose: byId.get(f.stayId)?.purpose ?? null,
    purposeKey: byId.get(f.stayId)?.purposeKey ?? null,
  }));
}

const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const homeOf = (fold: Awaited<ReturnType<typeof foldContextFor>>) =>
  fold.places.find((p) => p.id === HOME_ID) ?? null;

const windowCheck = (zone: string | null, window: FixedPlaceWindow | null) =>
  window && zone ? (ms: number) => insideWindow(ms, zone, window) : undefined;

async function fixedPlaces(userId: string, w: Span, day: string): Promise<FixedPlaceCandidate[]> {
  const [fold, rows] = await Promise.all([
    foldContextFor(userId, w, day),
    prisma.travTrackFixedPlace.findMany({ where: { userId }, orderBy: { createdAt: "asc" } }),
  ]);
  const out: FixedPlaceCandidate[] = [];
  // Home as valid on each day of the read: a move inside a chunk changes it from that day on.
  type HomeRun = { home: NonNullable<ReturnType<typeof homeOf>>; from: string; until: string };
  const runs: HomeRun[] = [];
  for (let d = utcDay(w.fromMs); d <= utcDay(w.untilMs - 1); d = addDays(d, 1)) {
    const h = d === day ? homeOf(fold) : homeOf(await foldContextFor(userId, w, d));
    if (!h) continue;
    const last = runs[runs.length - 1];
    if (
      last &&
      last.home.lat === h.lat &&
      last.home.lon === h.lon &&
      addDays(last.until, 1) === d
    ) {
      last.until = d;
    } else runs.push({ home: h, from: d, until: d });
  }
  const open =
    runs.length === 1 &&
    runs[0].from === utcDay(w.fromMs) &&
    runs[0].until === utcDay(w.untilMs - 1);
  for (const r of runs) {
    out.push({
      id: HOME_ID,
      category: "home",
      name: r.home.name,
      lat: r.home.lat,
      lon: r.home.lon,
      radiusM: r.home.radiusM,
      // The fold leaves the zone null without a window; validity needs it either way.
      zone: r.home.zone ?? zoneOf({ lat: r.home.lat, lon: r.home.lon }),
      // Open-ended only when one home holds every day of the read; otherwise bounded to its days.
      validFrom: open ? null : r.from,
      validUntil: open ? null : r.until,
      inWindow: windowCheck(r.home.zone, r.home.window),
    });
  }
  for (const p of rows.map(toFixedPlace)) {
    out.push({
      id: p.id,
      category: p.category === "home" ? "other" : p.category,
      name: p.name,
      lat: p.lat!,
      lon: p.lon!,
      radiusM: p.radiusM,
      zone: p.zone,
      validFrom: p.validFrom,
      validUntil: p.validUntil,
      inWindow: windowCheck(p.zone, p.window),
    });
  }
  return out;
}

/** A trip's span: its local days in its own zones when known, else its stored instants. */
export function tripSpan(t: {
  startDate: Date | null;
  endDate: Date | null;
  startDay: Date | null;
  endDay: Date | null;
  startZone: string | null;
  endZone: string | null;
}): Span | null {
  if (t.startDay && t.endDay) {
    const sz = isValidZone(t.startZone) ? t.startZone : "UTC";
    const ez = isValidZone(t.endZone) ? t.endZone : "UTC";
    return {
      fromMs: localDayStartMs(fromDbDate(t.startDay), sz),
      untilMs: localDayStartMs(addDays(fromDbDate(t.endDay), 1), ez),
    };
  }
  if (t.startDate && t.endDate) {
    return { fromMs: t.startDate.getTime(), untilMs: t.endDate.getTime() + 86_400_000 };
  }
  return null;
}

export async function tripsIn(userId: string, w: Span | null) {
  const rows = await prisma.trip.findMany({
    where: { userId },
    select: {
      id: true,
      name: true,
      category: true,
      startDate: true,
      endDate: true,
      startDay: true,
      endDay: true,
      startZone: true,
      endZone: true,
    },
  });
  return rows.flatMap((t) => {
    const span = tripSpan(t);
    if (!span || span.untilMs <= span.fromMs) return [];
    if (w && (span.untilMs <= w.fromMs || span.fromMs >= w.untilMs)) return [];
    return [{ id: t.id, name: t.name, category: t.category, ...span }];
  });
}

export async function loadCandidates(userId: string, w: Span, day: string): Promise<Candidates> {
  const [c, v, s, f, t] = await Promise.all([
    corrections(userId, w),
    visits(userId, w),
    stays(userId, w),
    fixedPlaces(userId, w, day),
    tripsIn(userId, w),
  ]);
  const trips: TripCandidate[] = t.map(({ id, category, fromMs, untilMs }) => ({
    id,
    category,
    fromMs,
    untilMs,
  }));
  return { corrections: c, visits: v, stays: s, fixedPlaces: f, trips };
}
