import { deriveDay } from "../dayDerivation";
import type { Span } from "../readSafe";
import { ingestTrack, type IngestedTrack } from "../../tour/tracks/ingestTrack";
import type { ParsedTrack } from "../../tour/tracks/parseGpx";

/**
 * The recorded span as ONE track, measured like an imported one (forgejo#316
 * follow-up, rc.67 device test): a tour from the track without a
 * `trip_route_tracks` row read as planned — distance from its legs, the
 * open-data elevation profile. The points are the privacy-safe, bad-fix-free
 * ones the day view draws (`deriveDay`), so a privacy zone's inside never
 * reaches the stored line; distance, climb and moving time are measured on
 * them by `ingestTrack`, exactly as for a GPX file or a Dawarich pull.
 */
export async function recordedTrackOf(userId: string, span: Span): Promise<IngestedTrack | null> {
  const { read } = await deriveDay(userId, span);
  const parsed: ParsedTrack = {
    points: [],
    segmentStarts: [],
    startedAt: null,
    endedAt: null,
    name: null,
    elevations: [],
    times: [],
    accuracies: [],
  };
  for (const segment of read.segments) {
    if (segment.length < 2) continue;
    parsed.segmentStarts.push(parsed.points.length);
    for (const point of segment) {
      const [t, lat, lon, accuracyM] = point;
      parsed.points.push([lon, lat]);
      parsed.times!.push(t);
      parsed.accuracies!.push(accuracyM);
      parsed.elevations!.push(read.rowOf(point)?.altitudeM ?? null);
    }
  }
  if (parsed.points.length < 2) return null;
  parsed.startedAt = new Date(parsed.times![0]!);
  parsed.endedAt = new Date(parsed.times![parsed.times!.length - 1]!);
  return ingestTrack(parsed);
}
