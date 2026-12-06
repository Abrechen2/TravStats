import { serializeTime, type TimeValue } from "../../shared/time/wire";
import { zoneOf } from "../../shared/time/zoneOf";

/**
 * `times.takenAt` of a photo (ADR 0002 D3, S1): the instant it was taken, on the clock of the place
 * where it was taken. The place is the photo's own coordinates (EXIF, stored on a trip photo);
 * where the server holds no position the instant still goes out, with `zone: null` — a labelled
 * UTC reading, never a zone guessed from the trip, the profile or the viewer.
 */
export interface PhotoTimes {
  takenAt: TimeValue | null;
}

export function photoTimes(
  takenAt: Date | string | null | undefined,
  lat: number | null | undefined,
  lon: number | null | undefined
): PhotoTimes {
  if (takenAt === null || takenAt === undefined) return { takenAt: null };
  const at = takenAt instanceof Date ? takenAt : new Date(takenAt);
  if (Number.isNaN(at.getTime())) return { takenAt: null };
  const zone = typeof lat === "number" && typeof lon === "number" ? zoneOf({ lat, lon }) : null;
  return { takenAt: serializeTime(at, zone, "minute", "stored") };
}
