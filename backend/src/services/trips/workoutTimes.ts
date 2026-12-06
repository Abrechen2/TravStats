import { prisma } from "../../db";
import { Prisma } from "../../prisma";
import { serializeTime, type TimeValue } from "../../shared/time/wire";
import { zoneOf } from "../../shared/time/zoneOf";

/**
 * `times` of a recorded workout (a `TripRouteTrack`), ADR 0002 D3: `startedAt` is the instant the
 * recording began, read on the clock of the place it began at — the zone of the line's FIRST
 * vertex. A recording without timestamps (`timesKnown = false`) only has the day the user gave at
 * import, so it goes out with precision `day`; a line with no usable first vertex has no zone and
 * goes out as UTC with `zone: null`, labelled — never as a guess.
 */
export interface WorkoutTimes {
  startedAt: TimeValue | null;
}

export interface WorkoutTimeColumns {
  id: string;
  startedAt: Date;
  timesKnown?: boolean;
}

/** The zone of each track's first vertex, in one read for all of them (geometry never leaves the DB). */
export async function trackStartZones(ids: readonly string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (ids.length === 0) return out;
  const rows = await prisma.$queryRaw<
    Array<{ id: string; lon: number | null; lat: number | null }>
  >(
    Prisma.sql`
      SELECT id,
             (geometry -> 0 ->> 0)::float8 AS lon,
             (geometry -> 0 ->> 1)::float8 AS lat
      FROM trip_route_tracks
      WHERE id IN (${Prisma.join([...ids])})`
  );
  for (const r of rows) {
    out.set(
      r.id,
      typeof r.lat === "number" && typeof r.lon === "number"
        ? zoneOf({ lat: r.lat, lon: r.lon })
        : null
    );
  }
  return out;
}

export function workoutTimes(
  track: WorkoutTimeColumns | null,
  zones: ReadonlyMap<string, string | null>
): WorkoutTimes {
  if (!track) return { startedAt: null };
  return {
    startedAt: serializeTime(
      track.startedAt,
      zones.get(track.id) ?? null,
      track.timesKnown === false ? "day" : "minute"
    ),
  };
}
