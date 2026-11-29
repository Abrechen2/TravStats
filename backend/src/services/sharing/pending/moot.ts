/**
 * A held change nobody can see (owner, 2026-11-29): the server decides, from the stored facts and
 * never from how a client rounds them. A group is moot when its facts are exactly equal, or when it
 * is one coordinate of a latitude/longitude pair whose points lie under {@link SAME_PLACE_METERS}
 * apart. A conflict or a downgrade is a decision and never moot.
 */
export const SAME_PLACE_METERS = 100;
const EARTH_RADIUS_M = 6_371_000;

type Facts = Record<string, unknown>;

const PAIRS: [string, string][] = [
  ["lat", "lon"],
  ["depLat", "depLon"],
  ["arrLat", "arrLon"],
  ["eventLat", "eventLon"],
  ["patternLat", "patternLon"],
];

const rad = (d: number) => (d * Math.PI) / 180;

export function metersBetween(a: [number, number], b: [number, number]): number {
  const h =
    Math.sin(rad(b[0] - a[0]) / 2) ** 2 +
    Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

const closeBy = (a: Facts, b: Facts, lat: string, lon: string): boolean => {
  const v = [num(a[lat]), num(a[lon]), num(b[lat]), num(b[lon])];
  if (v.some((x) => x === null)) return false;
  return metersBetween([v[0]!, v[1]!], [v[2]!, v[3]!]) < SAME_PLACE_METERS;
};

/**
 * Is a group of `fields` moot, given the reader's facts and the merged incoming ones? A coordinate
 * is judged with its partner (a longitude alone says nothing about metres); `lodging` is one fact
 * holding the house, coordinates included.
 */
export function isMootGroup(fields: readonly string[], here: Facts, there: Facts): boolean {
  if (fields.every((f) => same(here[f], there[f]))) return true;
  if (fields.length !== 1) return false;
  const [field] = fields;
  const pair = PAIRS.find(([la, lo]) => field === la || field === lo);
  if (pair) return closeBy(here, there, pair[0], pair[1]);
  if (field === "lodging") {
    const h = (here.lodging ?? {}) as Facts;
    const t = (there.lodging ?? {}) as Facts;
    const rest = new Set([...Object.keys(h), ...Object.keys(t)]);
    rest.delete("lat");
    rest.delete("lon");
    return [...rest].every((k) => same(h[k], t[k])) && closeBy(h, t, "lat", "lon");
  }
  return false;
}

/** One update group of a held change, as `readUpdate` returns it. */
export interface MootCandidate {
  downgrade: boolean;
  conflict: boolean;
  group: { group: { kind: string; fields: readonly string[] } };
}

/** The single judgement the list and the close action share: a decision is never moot. */
export function isMootUpdate(g: MootCandidate, here: Facts, there: Facts): boolean {
  return (
    !g.downgrade &&
    !g.conflict &&
    g.group.group.kind !== "line" &&
    isMootGroup(g.group.group.fields, here, there)
  );
}
