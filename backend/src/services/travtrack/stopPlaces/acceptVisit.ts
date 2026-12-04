import { prisma, type DbTransaction } from "../../../db";
import { zoneOf } from "../../../shared/time/zoneOf";
import { toLocal } from "../../../shared/time/instant";
import { recheckAchievements } from "../../../utils/achievements";
import logger from "../../../utils/logger";
import { meters } from "../../dawarich/stays/detect";
import { SAME_STOP_M, askPlugins, type PluginAnswer, type StopForPlugins } from "../../plugins/ask";
import {
  SHARE_TX_TIMEOUT_MS,
  propagateDelete,
  propagateWrite,
  shareSnapshot,
} from "../../sharing/propagate";
import { scheduleVisitAutoLink } from "../../places/visitPhotoAutoLink";
import { VISIT_TIME_SLACK_MS } from "../legs/visitPlaces";
import { takeTravTrackLock } from "../lock";
import type { Stop } from "../legs/types";

/**
 * An explicit accept in the day view is the owner's own decision, so it makes the place and the
 * place visit for the stop (prod 01.12.2026, rc.60: "Hotel Kronelamm im Schwarzwald" accepted for
 * a stop and found nowhere under Orte, because only a `travtrack_stop_places` name was written).
 * It is an explicit override and no conflict with "track never a visit": that rule forbids
 * AUTOMATIC visits from track data.
 *
 * The place visit is the one record. A name stored in `travtrack_stop_places` is dropped when the
 * visit is written, and the day view names the stop from the visit (`legs/visitPlaces.ts`), so
 * deleting the visit under Orte also takes the name off the stop. `created_by = track_day` marks
 * what this made, so undo removes exactly that and a second accept finds the visit again.
 */

export const TRACK_DAY = "track_day";
/** A place found by name is the same place within this distance. */
export const SAME_PLACE_M = 75;

type Named = { name: string; lat: number | null; lon: number | null };

const normalize = (s: string): string =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** Same name, or one sits whole words inside the other ("Hotel Krone" in "Hotel Krone Lamm"). */
export function similarNames(a: string, b: string): boolean {
  const [x, y] = [normalize(a), normalize(b)];
  if (x.length === 0 || y.length === 0) return false;
  return x === y || ` ${x} `.includes(` ${y} `) || ` ${y} `.includes(` ${x} `);
}

async function placeFor(tx: DbTransaction, userId: string, stop: Stop, named: Named) {
  const at = { lat: named.lat ?? stop.anchor.lat, lon: named.lon ?? stop.anchor.lon };
  const slack = 0.002; // ~220 m, generous box; the distance check below is exact
  const near = await tx.place.findMany({
    where: {
      userId,
      lat: { gte: at.lat - slack, lte: at.lat + slack },
      lon: { gte: at.lon - slack * 2, lte: at.lon + slack * 2 },
    },
  });
  const found = near
    .filter(
      (p) =>
        p.lat !== null &&
        p.lon !== null &&
        meters({ lat: p.lat, lon: p.lon }, at) <= SAME_PLACE_M &&
        similarNames(p.name, named.name)
    )
    .sort(
      (a, b) => meters({ lat: a.lat!, lon: a.lon! }, at) - meters({ lat: b.lat!, lon: b.lon! }, at)
    )[0];
  if (found) return { place: found, created: false };
  const place = await tx.place.create({
    data: {
      userId,
      name: named.name,
      lat: at.lat,
      lon: at.lon,
      category: "other",
      dataSource: "manual",
      visited: true,
      createdBy: TRACK_DAY,
    },
  });
  return { place, created: true };
}

/** The visit this stop already has: one `track_day` made for it, else any at the place inside it. */
async function visitOf(tx: DbTransaction, userId: string, stop: Stop, placeId: string) {
  const made = await tx.placeVisit.findFirst({
    where: { userId, createdBy: TRACK_DAY, visitedAtUtc: new Date(stop.fromMs) },
  });
  if (made) return made;
  return tx.placeVisit.findFirst({
    where: {
      userId,
      placeId,
      visitedAtUtc: {
        gte: new Date(stop.fromMs - VISIT_TIME_SLACK_MS),
        lte: new Date(stop.untilMs),
      },
      OR: [{ visitedPrecision: null }, { visitedPrecision: { not: "day" } }],
    },
  });
}

/** The visit's time as the writers of `place_visits` store it (ADR 0002). */
function timeColumns(atMs: number, place: { lat: number | null; lon: number | null }) {
  const utc = new Date(atMs);
  const zone = zoneOf(place);
  if (!zone)
    return {
      visitedAt: utc,
      visitedAtUtc: utc,
      visitedZone: null,
      visitedPrecision: "minute" as const,
    };
  return {
    visitedAt: new Date(`${toLocal(utc, zone).local}Z`),
    visitedAtUtc: utc,
    visitedZone: zone,
    visitedPrecision: "minute" as const,
  };
}

async function dropOrphan(tx: DbTransaction, userId: string, placeId: string): Promise<void> {
  const place = await tx.place.findFirst({ where: { id: placeId, userId } });
  if (place?.createdBy !== TRACK_DAY) return;
  if ((await tx.placeVisit.count({ where: { placeId } })) > 0) return;
  await tx.place.delete({ where: { id: placeId } });
}

export type AcceptedVisit = { placeId: string; visitId: string; placeCreated: boolean };

/** Create or reuse the place and the visit for an accepted stop; running it again changes nothing. */
export async function recordAcceptedVisit(
  userId: string,
  stop: Stop,
  named: Named
): Promise<AcceptedVisit> {
  const result = await prisma.$transaction(
    async (tx) => {
      await takeTravTrackLock(tx, userId);
      const { place, created } = await placeFor(tx, userId, stop, named);
      const existing = await visitOf(tx, userId, stop, place.id);
      let visit = existing;
      if (!visit) {
        visit = await tx.placeVisit.create({
          data: {
            userId,
            placeId: place.id,
            ...timeColumns(stop.fromMs, place),
            writtenVia: "suggestion",
            provenance: "recorded",
            createdBy: TRACK_DAY,
          },
        });
      } else if (visit.placeId !== place.id) {
        // The owner picked another name for the same stop: the visit follows, the old place stays
        // only if something else holds it.
        const oldPlaceId = visit.placeId;
        visit = await tx.placeVisit.update({
          where: { id: visit.id },
          data: { placeId: place.id },
        });
        await dropOrphan(tx, userId, oldPlaceId);
      }
      if (!place.visited)
        await tx.place.update({ where: { id: place.id }, data: { visited: true } });
      await propagateWrite(tx, userId, "placeVisit", visit.id);
      return {
        placeId: place.id,
        visitId: visit.id,
        placeCreated: created,
        visitCreated: !existing,
      };
    },
    { timeout: SHARE_TX_TIMEOUT_MS }
  );
  if (result.visitCreated) scheduleVisitAutoLink(userId, result.visitId);
  await recheckAchievements(userId, "TravTrack day view accept");
  return { placeId: result.placeId, visitId: result.visitId, placeCreated: result.placeCreated };
}

/**
 * Undo: the visit `track_day` made for the stop goes, and with it a place only it made. A visit
 * the owner has since given a note or a rating stays — it is theirs now.
 */
export async function removeAcceptedVisit(userId: string, stop: Stop): Promise<number> {
  const removed = await prisma.$transaction(
    async (tx) => {
      await takeTravTrackLock(tx, userId);
      const visits = await tx.placeVisit.findMany({
        where: {
          userId,
          createdBy: TRACK_DAY,
          visitedAtUtc: { gte: new Date(stop.fromMs), lte: new Date(stop.fromMs) },
          notes: null,
          rating: null,
        },
      });
      for (const v of visits) {
        const before = await shareSnapshot(tx, "placeVisit", v.id);
        await tx.placeVisit.delete({ where: { id: v.id } });
        await propagateDelete(tx, userId, before);
        await dropOrphan(tx, userId, v.placeId);
      }
      return visits.length;
    },
    { timeout: SHARE_TX_TIMEOUT_MS }
  );
  if (removed > 0) await recheckAchievements(userId, "TravTrack day view undo");
  return removed;
}

/**
 * Ask the suggestion plugins again about an accepted stop, with the chosen name as the nearest
 * own place (the contract's `nearestPlace`) and as `placeName` for a plugin that declared that
 * capability — both below 1 km precision only. An answer's purpose (the account's purpose for the
 * plugin, if set) lands on the visit unless the owner has set one. Never throws: the accept stands either way, and the failure is logged.
 */
export async function reaskPlugins(
  userId: string,
  stop: Stop,
  named: Named,
  visitId: string
): Promise<PluginAnswer[]> {
  try {
    const at = { lat: named.lat ?? stop.anchor.lat, lon: named.lon ?? stop.anchor.lon };
    const slack = (SAME_STOP_M + 1000) / 111_320;
    const plugins = await prisma.suggestionPlugin.findMany({
      where: { userId, enabled: true },
      select: { id: true },
    });
    if (plugins.length === 0) return [];
    // Marked, never deleted: the hourly and daily limits keep counting every call ever made.
    await prisma.suggestionPluginCall.updateMany({
      data: { invalidatedAt: new Date() },
      where: {
        invalidatedAt: null,
        pluginId: { in: plugins.map((p) => p.id) },
        outcome: { in: ["ok", "empty"] },
        stopStartAt: { lte: new Date(stop.untilMs) },
        stopEndAt: { gte: new Date(stop.fromMs) },
        lat: { gte: stop.anchor.lat - slack, lte: stop.anchor.lat + slack },
        lon: { gte: stop.anchor.lon - slack * 2, lte: stop.anchor.lon + slack * 2 },
      },
    });
    const forPlugins: StopForPlugins = {
      fromMs: stop.fromMs,
      untilMs: stop.untilMs,
      ...at,
      zone: zoneOf(at) ?? "UTC",
      nearestPlace: { name: named.name, distanceMeters: 0 },
      placeName: named.name,
    };
    const asked = await askPlugins(userId, forPlugins);
    const top = [...asked.answers].sort(
      (a, b) => b.suggestion.confidence - a.suggestion.confidence
    )[0];
    // The catalogue key when the account gave the plugin a purpose: the visit then carries the
    // detail (a custom purpose included) and its kind through the purpose write hook.
    const purpose = top?.suggestion.purposeKey ?? top?.suggestion.purpose;
    if (purpose)
      await prisma.$transaction(
        async (tx) => {
          const set = await tx.placeVisit.updateMany({
            where: { id: visitId, userId, purpose: null },
            data: { purpose },
          });
          if (set.count > 0) await propagateWrite(tx, userId, "placeVisit", visitId);
        },
        { timeout: SHARE_TX_TIMEOUT_MS }
      );
    return asked.answers;
  } catch (error) {
    logger.warn(
      { operation: "travtrack.stop.reask", err: error },
      "Plugins could not be asked again about an accepted stop"
    );
    return [];
  }
}
