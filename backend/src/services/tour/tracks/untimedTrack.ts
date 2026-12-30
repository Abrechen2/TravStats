import { createHash } from "crypto";

import { prisma } from "../../../db";
import { toInstant } from "../../../shared/time/instant";
import { zoneOf } from "../../../shared/time/zoneOf";
import { polylineDistanceKm } from "../../cruiseDistance/polylineDistance";
import type { ParsedTrack } from "./parseGpx";

/**
 * Recordings with no timestamps — a Kurviger / Calimoto / MyRoute-app export,
 * a planned `<rte>`, a ride a relative saved without times. The file knows
 * WHERE; the user says WHEN. Nothing here invents a duration: the track is
 * stored with `timesKnown = false`, its start being only the day (and start)
 * the user typed.
 */

/** Local clock time used when the user gave a day but no start. */
const DEFAULT_START = "12:00";

export interface SourceApp {
  /** Shown to the user and stored as a tag on a tour the import creates. */
  name: string;
  /** The app or device is for motorcycles, so Motorrad is preselected. */
  motorcycle: boolean;
}

const SOURCE_APPS: ReadonlyArray<{ pattern: RegExp; app: SourceApp }> = [
  { pattern: /kurviger/i, app: { name: "Kurviger", motorcycle: true } },
  { pattern: /calimoto/i, app: { name: "Calimoto", motorcycle: true } },
  { pattern: /\brever\b/i, app: { name: "REVER", motorcycle: true } },
  { pattern: /my\s*-?\s*route/i, app: { name: "MyRoute-app", motorcycle: true } },
  { pattern: /z[uū]mo/i, app: { name: "Garmin zūmo", motorcycle: true } },
  { pattern: /basecamp|garmin\s*explore/i, app: { name: "Garmin", motorcycle: false } },
];

/** The app a GPX's `creator` names, or null for one we do not know. */
export function detectSourceApp(creator: string | null | undefined): SourceApp | null {
  if (!creator) return null;
  return SOURCE_APPS.find((s) => s.pattern.test(creator))?.app ?? null;
}

export const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
export const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** The calendar day of a timestamp, as `YYYY-MM-DD` (UTC — a file's own clock has no place). */
export function dayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * The day the file itself suggests: its `<metadata><time>`, when it has one.
 * Null otherwise — the caller may still offer something else (a file's
 * modification time), which this server never sees.
 */
export function suggestedDay(parsed: ParsedTrack): string | null {
  return parsed.metadataTime ? dayOf(parsed.metadataTime) : null;
}

/**
 * The instant `day` + `startTime` (default local midday) denotes at the
 * recording's first point. A place with no known zone reads as UTC, which
 * only shifts a stored placeholder, never the day the user typed (that is
 * written to `tourDate` as typed).
 */
export function untimedInstant(parsed: ParsedTrack, day: string, startTime?: string | null): Date {
  const [lon, lat] = parsed.points[0] ?? [0, 0];
  const zone = zoneOf({ lat, lon }) ?? "UTC";
  return toInstant(`${day}T${startTime ?? DEFAULT_START}`, zone, { origin: "typed" }).utc;
}

/** `HH:MM` → minutes after local midnight, the shape `tourStartMinute` takes. */
export function minuteOfTime(time: string): number {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
}

/**
 * A fingerprint of the GEOMETRY, independent of the app that wrote the file:
 * the same ride exported twice, or re-saved with other metadata, hashes alike.
 * Coordinates are rounded to 5 decimals (about a metre).
 */
export function geometryHash(points: ReadonlyArray<[number, number]>): string {
  const h = createHash("sha256");
  for (const [lon, lat] of points) h.update(`${lon.toFixed(5)},${lat.toFixed(5)};`);
  return `geo:${h.digest("hex")}`;
}

/**
 * The reference a recording file is stored under, so that the same file is one
 * recording whichever way it came in (tour editor or archive import). A file
 * with no times of its own is known by its line, a timed one by its bytes.
 */
export function recordingFileRef(
  content: Buffer,
  points: ReadonlyArray<[number, number]>,
  timesKnown: boolean
): string {
  return timesKnown
    ? `sha256:${createHash("sha256").update(content).digest("hex")}`
    : geometryHash(points);
}

/** Start and end within this many km, and length within `NEAR_LENGTH_RATIO`, is the same ride. */
const NEAR_ENDPOINT_KM = 0.15;
const NEAR_LENGTH_RATIO = 0.02;
const NEAR_LENGTH_FLOOR_KM = 0.2;
/** The halfway point must agree too: two loops from one home share start, end and length. */
const NEAR_MIDPOINT_KM = 0.4;

/** The point halfway along a line, by length — what tells two loops from one start apart. */
function midpoint(line: ReadonlyArray<[number, number]>): [number, number] {
  const cumulative = [0];
  for (let i = 1; i < line.length; i++) {
    cumulative.push(cumulative[i - 1] + polylineDistanceKm([line[i - 1], line[i]]));
  }
  const half = cumulative[cumulative.length - 1] / 2;
  const next = Math.max(
    1,
    cumulative.findIndex((c) => c >= half)
  );
  // Interpolate inside the segment: a stored line is simplified, a straight
  // road may be two vertices, and "the first vertex past half" would be its end.
  const span = cumulative[next] - cumulative[next - 1];
  const t = span > 0 ? (half - cumulative[next - 1]) / span : 0;
  const [a, b] = [line[next - 1], line[next]];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

function isLine(geometry: unknown): geometry is Array<[number, number]> {
  return (
    Array.isArray(geometry) &&
    geometry.length >= 2 &&
    geometry.every((p) => Array.isArray(p) && typeof p[0] === "number" && typeof p[1] === "number")
  );
}

/**
 * The caller's stored track that is the same ride as this one: start and end
 * within 150 m, the halfway point within 400 m and a length within 2 %. No times needed — this is what stands
 * in for "same day, same span" when the file has none. The point list is the
 * RAW one, so its first and last point are the ride's own ends.
 */
export async function findNearDuplicate(
  userId: string,
  points: ReadonlyArray<[number, number]>,
  distanceKm: number
): Promise<{ routeId: string; routeName: string } | null> {
  if (points.length < 2) return null;
  const slack = Math.max(NEAR_LENGTH_FLOOR_KM, distanceKm * NEAR_LENGTH_RATIO);
  const candidates = await prisma.tripRouteTrack.findMany({
    where: {
      route: { userId },
      distanceKm: { gte: distanceKm - slack, lte: distanceKm + slack },
    },
    select: { geometry: true, route: { select: { id: true, name: true } } },
    take: 200,
  });
  const start = points[0];
  const end = points[points.length - 1];
  const middle = midpoint(points);
  for (const c of candidates) {
    if (!isLine(c.geometry)) continue;
    const line = c.geometry;
    if (
      polylineDistanceKm([start, line[0]]) <= NEAR_ENDPOINT_KM &&
      polylineDistanceKm([end, line[line.length - 1]]) <= NEAR_ENDPOINT_KM &&
      polylineDistanceKm([middle, midpoint(line)]) <= NEAR_MIDPOINT_KM
    ) {
      return { routeId: c.route.id, routeName: c.route.name };
    }
  }
  return null;
}
