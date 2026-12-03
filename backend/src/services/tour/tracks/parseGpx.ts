import { XMLParser, XMLValidator } from "fast-xml-parser";

/**
 * Pure GPX -> ParsedTrack parsing. No file system, no database, no network:
 * an XML string in, a structure out (or `null` if the file cannot be read
 * at all).
 *
 * `startedAt`/`endedAt` are nullable by controller ruling (2026-08-29, task 2
 * of the tour-tracks-p3b feature): the plan this task derives from declared
 * `startedAt: Date` while its own test case demanded that a GPX with no
 * `<time>` elements still parse — the two cannot both hold. The resolution:
 * parsing SUCCEEDS without timestamps and reports `null` for both fields.
 * The caller (`ingestTrack`, task 3) is what refuses to STORE a track with
 * no time window — putting that refusal here would conflate "this file is
 * unreadable" with "this file is readable but we cannot use it", and the
 * upload endpoint owes the user a different message for each.
 */

export interface ParsedTrack {
  /** `[lon, lat]` tuples, GeoJSON order, in travel order. */
  points: Array<[number, number]>;
  /**
   * Where each RECORDING segment starts inside `points`. Always begins with 0.
   *
   * GPX separates continuous stretches of recording with `<trkseg>`, and the
   * gap between two of them is precisely what was NOT recorded — the receiver
   * was off, or lost its fix. Flattening every segment into one list turned
   * each of those gaps into a straight line that the distance then counted as
   * travelled: two 1.1 km stretches ten degrees apart measured 1113 km
   * (audit finding AUD-033). The boundaries are carried so nothing downstream
   * has to guess where the recording stopped.
   *
   * Primary source: GPX 1.1, `trksegType` —
   * https://www.topografix.com/GPX/1/1/#type_trksegType
   */
  segmentStarts: number[];
  startedAt: Date | null;
  endedAt: Date | null;
  name: string | null;
  /**
   * Metres above sea level per point, aligned with `points`; `null` where the
   * file had no reading. Optional because a Dawarich pull carries none.
   */
  elevations?: Array<number | null>;
  /** Epoch milliseconds per point, aligned with `points`; `null` where absent. */
  times?: Array<number | null>;
  /**
   * The phone's reported horizontal accuracy in metres per point, aligned
   * with `points`; `null` where absent. Only a phone source carries it (a
   * Dawarich pull, the flight recorder); the jitter filter reads it.
   */
  accuracies?: Array<number | null>;
  /**
   * Set by the jitter filter (`services/tracks/recordingJitter.ts`): how many
   * fixes of the recording it removed, or `null` when it could not check
   * (no times). Absent on a track that never went through it.
   */
  jitterDropped?: number | null;
  /** Set by the jitter filter: how many fixes the recording had before it. */
  rawPointCount?: number;
  /** The GPX root's `creator` attribute (the writing app or device), when present. */
  creator?: string | null;
  /** `<metadata><time>` — when the file was made, never a point's time. */
  metadataTime?: Date | null;
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  parseAttributeValue: true,
  trimValues: true,
});

/** A parsed XML element, before we have checked what is actually inside it. */
type XmlNode = Record<string, unknown>;

function isXmlNode(value: unknown): value is XmlNode {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * fast-xml-parser returns a bare object for exactly one sibling tag and an
 * array once there are two or more of the same tag. A parser that only reads
 * the bare-object shape truncates every file with two-or-more `<trkseg>` or
 * `<trkpt>` elements — which is most real recordings. Normalising through
 * this everywhere is what makes that shape difference invisible to the rest
 * of the module.
 */
function toArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function toValidDate(value: unknown): Date | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

function toNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

interface RawPoint {
  lon: number;
  lat: number;
  time: Date | null;
  ele: number | null;
}

/**
 * Reads one `<trkpt>` or `<rtept>` element. Returns `null` when `lat`/`lon`
 * is missing, non-numeric, or out of range (`|lat| > 90`, `|lon| > 180`) —
 * the caller drops that single point rather than rejecting the whole file.
 */
function parsePoint(node: unknown): RawPoint | null {
  if (!isXmlNode(node)) return null;
  const lat = toFiniteNumber(node["@_lat"]);
  const lon = toFiniteNumber(node["@_lon"]);
  if (lat === null || lon === null) return null;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lon, lat, time: toValidDate(node["time"]), ele: toFiniteNumber(node["ele"]) };
}

interface Collected {
  points: RawPoint[];
  /** Start index of each recording segment within `points`. */
  segmentStarts: number[];
  name: string | null;
}

/** Every `<trkpt>` from every `<trkseg>` of every `<trk>`, in file order. */
function collectFromTracks(gpx: XmlNode): Collected | null {
  const tracks = toArray(gpx["trk"]).filter(isXmlNode);
  if (tracks.length === 0) return null;

  const points: RawPoint[] = [];
  const segmentStarts: number[] = [];
  let name: string | null = null;
  for (const track of tracks) {
    name ??= toNonEmptyString(track["name"]);
    const segments = toArray(track["trkseg"]).filter(isXmlNode);
    for (const segment of segments) {
      const startedAtIndex = points.length;
      for (const rawPoint of toArray(segment["trkpt"])) {
        const point = parsePoint(rawPoint);
        if (point) points.push(point);
      }
      // A segment that contributed no usable point is not a break — recording
      // never stopped, the file just held nothing readable there.
      if (points.length > startedAtIndex) segmentStarts.push(startedAtIndex);
    }
    // Separate `<trk>` elements are separate recordings too, and the first
    // segment of the next one already pushed its own start above.
  }
  return { points, segmentStarts, name };
}

/** Every `<rtept>` from every `<rte>`, for exporters that emit routes instead of tracks. */
function collectFromRoutes(gpx: XmlNode): Collected | null {
  const routes = toArray(gpx["rte"]).filter(isXmlNode);
  if (routes.length === 0) return null;

  const points: RawPoint[] = [];
  const segmentStarts: number[] = [];
  let name: string | null = null;
  for (const route of routes) {
    name ??= toNonEmptyString(route["name"]);
    const startedAtIndex = points.length;
    for (const rawPoint of toArray(route["rtept"])) {
      const point = parsePoint(rawPoint);
      if (point) points.push(point);
    }
    // Each `<rte>` is its own planned route — the same boundary as `<trkseg>`.
    if (points.length > startedAtIndex) segmentStarts.push(startedAtIndex);
  }
  return { points, segmentStarts, name };
}

function findGpxRoot(parsed: unknown): XmlNode | null {
  if (!isXmlNode(parsed)) return null;
  const gpx = parsed["gpx"];
  return isXmlNode(gpx) ? gpx : null;
}

/**
 * The earliest and latest of a list of epoch-millisecond timestamps.
 *
 * Deliberately NOT `Math.min(...values)` / `Math.max(...values)`: spreading
 * an array into a call's arguments has an engine call-argument ceiling
 * (tens of thousands, well below a multi-day 1 Hz recording's point count).
 * Past that ceiling the spread throws, the outer try/catch in `parseGpx`
 * swallows it, and a perfectly valid file comes back `null` — indistinguishable
 * from malformed XML to the caller. A single pass has no such ceiling.
 */
function timeWindow(values: readonly number[]): { min: number; max: number } | null {
  if (values.length === 0) return null;
  let min = values[0];
  let max = values[0];
  for (let i = 1; i < values.length; i++) {
    const v = values[i];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { min, max };
}

export function parseGpx(xml: string): ParsedTrack | null {
  if (typeof xml !== "string" || xml.trim() === "") return null;

  try {
    // fast-xml-parser's own parse() is a best-effort reader and does not
    // reliably reject malformed markup (unclosed tags, mismatched nesting)
    // on its own — validate first so "unreadable" reliably means `null`.
    if (XMLValidator.validate(xml) !== true) return null;

    const parsed: unknown = parser.parse(xml);
    const gpx = findGpxRoot(parsed);
    if (!gpx) return null;

    const collected = collectFromTracks(gpx) ?? collectFromRoutes(gpx);
    if (!collected || collected.points.length < 2) return null;

    const points: Array<[number, number]> = collected.points.map((p) => [p.lon, p.lat]);
    const timestamps = collected.points
      .map((p) => p.time)
      .filter((t): t is Date => t !== null)
      .map((t) => t.getTime());

    const window = timeWindow(timestamps);
    const startedAt = window ? new Date(window.min) : null;
    const endedAt = window ? new Date(window.max) : null;

    return {
      points,
      segmentStarts: collected.segmentStarts.length > 0 ? collected.segmentStarts : [0],
      startedAt,
      endedAt,
      name: collected.name,
      elevations: collected.points.map((p) => p.ele),
      times: collected.points.map((p) => (p.time ? p.time.getTime() : null)),
      creator: toNonEmptyString(gpx["@_creator"]),
      metadataTime: isXmlNode(gpx["metadata"]) ? toValidDate(gpx["metadata"]["time"]) : null,
    };
  } catch {
    return null;
  }
}
