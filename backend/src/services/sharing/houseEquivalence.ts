import { haversineKm } from "../../shared/geo/haversine";
import type { ShareEntity } from "./adapters";
import { sameFact, type FactRecord } from "./factValues";

/**
 * Two servers geocode the same hotel on their own (the real link, rc.52): the coordinates land
 * 20–40 m apart, one says "Washington" and the other "Washington, D.C.", one has a country code
 * and the other none. Each of those was a conflict the person had to decide. A house is the same
 * house when every fact agrees, or is absent on one side, or — for the coordinates — lies within
 * `HOUSE_NEAR_M`, or — for the city — is the other name with a qualifier after a comma.
 */
export const HOUSE_NEAR_M = 100;

const isEmpty = (v: unknown): boolean => v === null || v === undefined || v === "";
// A Date is an object too, but no house: spread, it would become `{}` and be written as a time.
const asObject = (v: unknown): FactRecord | null =>
  v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date)
    ? (v as FactRecord)
    : null;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

function nearEnough(a: FactRecord, b: FactRecord): boolean {
  const [la, oa, lb, ob] = [num(a.lat), num(a.lon), num(b.lat), num(b.lon)];
  if (la === null || oa === null || lb === null || ob === null) return false;
  return haversineKm({ lat: la, lon: oa }, { lat: lb, lon: ob }) * 1000 < HOUSE_NEAR_M;
}

const cityKey = (v: unknown) => String(v).trim().toLocaleLowerCase();
/** "Washington" and "Washington, D.C.": one name, one with its qualifier. */
function sameCity(a: unknown, b: unknown): boolean {
  const [x, y] = [cityKey(a), cityKey(b)];
  return x === y || x.startsWith(`${y},`) || y.startsWith(`${x},`);
}

/** Whether two house records describe the same house (see the file comment). */
export function sameHouse(a: unknown, b: unknown): boolean {
  const x = asObject(a);
  const y = asObject(b);
  if (!x || !y) return sameFact(a, b);
  const near = nearEnough(x, y);
  for (const key of new Set([...Object.keys(x), ...Object.keys(y)])) {
    const [va, vb] = [x[key], y[key]];
    if (sameFact(va, vb) || isEmpty(va) || isEmpty(vb)) continue;
    if ((key === "lat" || key === "lon") && near) continue;
    if (key === "city" && sameCity(va, vb)) continue;
    return false;
  }
  return true;
}

/** `own` with the facts it lacks taken from `other`: absent against present takes the present. */
export function filledHouse(own: unknown, other: unknown): unknown {
  const x = asObject(own);
  const y = asObject(other);
  if (!x || !y) return own;
  const out: FactRecord = { ...x };
  for (const [key, v] of Object.entries(y)) if (isEmpty(out[key]) && !isEmpty(v)) out[key] = v;
  return out;
}

/** The house pseudo-fact of a stay, the one fact compared with this tolerance. */
export const isHouseFact = (entity: ShareEntity, key: string): boolean =>
  entity === "lodgingStay" && key === "lodging";

/** Equal, or the same house told apart only by two geocoders. */
export function equivalentFact(entity: ShareEntity, key: string, a: unknown, b: unknown): boolean {
  return sameFact(a, b) || (isHouseFact(entity, key) && sameHouse(a, b));
}
