import { TRACK_DAY } from "../stopPlaces/acceptVisit";
import { clipCoverage } from "./coverage";
import { prisma } from "../../../db";
import {
  ENTRY_WINDOW_ADAPTERS,
  logbookWindows,
  overlapShare,
} from "../../locationEvidence/journeys/entryWindows";
import { localDay } from "../../../shared/time/instant";
import { profileZoneOf } from "../../../shared/time/profileZone";
import { foldContextFor } from "../places/places";
import { staySuggestionsEnabled } from "../../settings/suggestionSwitches";
import type { SafeSpan, Span } from "../readSafe";
import { deriveLegs } from "./derive";
import type {
  Leg,
  LegMode,
  LegOverride,
  StayCandidate,
  Stop,
  StopPlaceRow,
  StopVisitRow,
} from "./types";
import { nameStopsFromVisits, VISIT_TIME_SLACK_MS } from "./visitPlaces";

/**
 * A day's legs and stops (spec 2026-11-03-travtrack-legs, S1), derived on
 * read from the privacy-safe segments, the logbook's movement entries and the
 * owner's stored mode corrections. Only the corrections are stored.
 */

export type { Leg, LegMode, Stop } from "./types";
export { LEG_MODES } from "./types";

async function movementWindows(userId: string, window: Span) {
  const windows = await logbookWindows(userId, window);
  return windows.filter((w) => {
    const adapter = ENTRY_WINDOW_ADAPTERS[w.domain];
    return !("none" in adapter) && adapter.movement === true;
  });
}

async function overridesIn(userId: string, window: Span): Promise<LegOverride[]> {
  const rows = await prisma.travTrackLegMode.findMany({
    where: {
      userId,
      fromMs: { lt: BigInt(window.untilMs) },
      untilMs: { gt: BigInt(window.fromMs) },
    },
    select: { fromMs: true, untilMs: true, mode: true, updatedAt: true },
  });
  return rows.map((r) => ({
    fromMs: Number(r.fromMs),
    untilMs: Number(r.untilMs),
    mode: r.mode as LegMode,
    updatedAtMs: r.updatedAt.getTime(),
  }));
}

async function stopPlacesIn(userId: string, window: Span): Promise<StopPlaceRow[]> {
  const rows = await prisma.travTrackStopPlace.findMany({
    where: {
      userId,
      fromMs: { lt: BigInt(window.untilMs) },
      untilMs: { gt: BigInt(window.fromMs) },
    },
    select: { fromMs: true, untilMs: true, name: true, lat: true, lon: true, updatedAt: true },
  });
  return rows.map((r) => ({
    fromMs: Number(r.fromMs),
    untilMs: Number(r.untilMs),
    name: r.name,
    lat: r.lat,
    lon: r.lon,
    updatedAtMs: r.updatedAt.getTime(),
  }));
}

/**
 * The account's place visits dated inside the window to the minute or finer, plus the visits the
 * window's accepted stays wrote, whatever their date (`visitPlaces.ts`).
 */
async function visitsIn(
  userId: string,
  window: Span,
  linkedIds: readonly string[]
): Promise<StopVisitRow[]> {
  const rows = await prisma.placeVisit.findMany({
    where: {
      userId,
      OR: [
        {
          visitedAtUtc: {
            gte: new Date(window.fromMs - VISIT_TIME_SLACK_MS),
            lt: new Date(window.untilMs),
          },
          // A visit known only to the day says nothing about which stop it was.
          OR: [{ visitedPrecision: null }, { visitedPrecision: { not: "day" } }],
        },
        ...(linkedIds.length > 0 ? [{ id: { in: [...linkedIds] } }] : []),
      ],
    },
    select: {
      id: true,
      visitedAtUtc: true,
      visitedPrecision: true,
      createdBy: true,
      place: { select: { id: true, name: true, lat: true, lon: true } },
    },
  });
  return rows.map((r) => ({
    id: r.id,
    placeId: r.place.id,
    name: r.place.name,
    lat: r.place.lat,
    lon: r.place.lon,
    fromAccept: r.createdBy === TRACK_DAY,
    atMs: r.visitedAtUtc === null || r.visitedPrecision === "day" ? null : r.visitedAtUtc.getTime(),
  }));
}

/** The spans the owner dismissed as "only a wait" (`stops/dismissed`). */
async function dismissalsIn(userId: string, window: Span): Promise<Span[]> {
  const rows = await prisma.travTrackStopDismissal.findMany({
    where: {
      userId,
      fromMs: { lt: BigInt(window.untilMs) },
      untilMs: { gt: BigInt(window.fromMs) },
    },
    select: { fromMs: true, untilMs: true },
  });
  return rows.map((r) => ({ fromMs: Number(r.fromMs), untilMs: Number(r.untilMs) }));
}

/** The TravTrack stay questions a stop may point at; none while stay suggestions are off. */
async function staysIn(userId: string, window: Span): Promise<StayCandidate[]> {
  if (!(await staySuggestionsEnabled(userId))) return [];
  const rows = await prisma.dawarichStay.findMany({
    where: {
      userId,
      provider: "travtrack",
      startAt: { lt: new Date(window.untilMs) },
      endAt: { gt: new Date(window.fromMs) },
    },
    select: {
      id: true,
      status: true,
      startAt: true,
      endAt: true,
      evidence: true,
      visitId: true,
      name: true,
    },
  });
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    fromMs: r.startAt.getTime(),
    untilMs: r.endAt.getTime(),
    evidence: r.evidence,
    visitId: r.visitId,
    name: r.name,
  }));
}

/** How far past the day the evidence a stay may rest on is read. */
export const STAY_CONTEXT_MS = 24 * 60 * 60_000;

/** A stop the owner dismissed: a stored span covers more than half of the WHOLE stay, before any clip. */
const isDismissed = (stop: Stop, dismissals: readonly Span[]) =>
  dismissals.some((d) => overlapShare(stop, d) > 0.5);

/** The stops that touch the day, clipped to it and flagged where the stay goes on past an edge. */
export function clipStops(stops: readonly Stop[], window: Span): Stop[] {
  return stops
    .filter((s) => s.untilMs > window.fromMs && s.fromMs < window.untilMs)
    .map((s) => ({
      ...clipCoverage(s, Math.max(s.fromMs, window.fromMs), Math.min(s.untilMs, window.untilMs)),
      ...(s.fromMs < window.fromMs ? { openStart: true as const } : {}),
      ...(s.untilMs > window.untilMs ? { openEnd: true as const } : {}),
    }));
}

/**
 * `context` is the same account read over the day PLUS `STAY_CONTEXT_MS` either side
 * (`readSafeTravTrack`, same privacy cut): legs come from the day alone, stops from the wider
 * read, so a stay across midnight is one stay on both days, clipped to each.
 */
export async function travTrackLegs(
  userId: string,
  window: Span,
  read: SafeSpan,
  context?: SafeSpan,
  /** The wall clock; the day holding it is the current day, whose last stay is still going. */
  nowMs?: number
): Promise<{ legs: Leg[]; stops: Stop[]; whole: Stop[] }> {
  // The day the window opens on, on the profile clock: the home that was valid then folds it.
  const { zone } = await profileZoneOf(userId);
  const day = localDay(new Date(window.fromMs), zone);
  const wide = context
    ? { fromMs: window.fromMs - STAY_CONTEXT_MS, untilMs: window.untilMs + STAY_CONTEXT_MS }
    : window;
  const [windows, overrides, stays, places, fold, dismissals] = await Promise.all([
    movementWindows(userId, wide),
    overridesIn(userId, wide),
    staysIn(userId, wide),
    stopPlacesIn(userId, wide),
    foldContextFor(userId, wide, day),
    dismissalsIn(userId, wide),
  ]);
  const linked = stays.flatMap((s) => (s.status === "accepted" && s.visitId ? [s.visitId] : []));
  const visits = await visitsIn(userId, wide, linked);
  const current = nowMs !== undefined && nowMs >= window.fromMs && nowMs < window.untilMs;
  const inputs = { windows, overrides, stays, places, fold, current };
  const derived = deriveLegs(read, inputs);
  // `whole` are the stays as the points make them, unclipped, with the dismissal read against
  // the whole stay: a row written from either part of a night shows on both days. The writes
  // (`stopPlaces/`) resolve a span to a stay through them.
  // A stop the owner holds a place visit for shows that place, on the view and for the writes alike.
  const whole = nameStopsFromVisits(
    context ? deriveLegs(context, inputs).stops : derived.stops,
    visits,
    stays,
    (context ?? read).circles
  ).map((s) => (isDismissed(s, dismissals) ? { ...s, dismissed: true as const } : s));
  return { legs: derived.legs, stops: context ? clipStops(whole, window) : whole, whole };
}
