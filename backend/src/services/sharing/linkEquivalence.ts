import logger from "../../utils/logger";
import { zoneOf } from "../../shared/time/zoneOf";
import { offsetMsAt } from "../../shared/time/zonedParts";
import type { ShareEntity } from "./adapters";
import { sameFact, type FactRecord } from "./factValues";
import { isHouseFact, sameHouse } from "./houseEquivalence";

/**
 * When two copies only LOOK different (the real link between two servers, 2026-11-28). The fact
 * comparison is byte equality on the JSON form, and three kinds of value differ in bytes while
 * meaning the same thing — each surfaced as a conflict the person had to decide:
 *
 * - a time on the same instant whose precision is `minute` on one side and empty on the other
 *   (an empty precision with a full timestamp has always meant a time of day);
 * - a cruise's computed legs, which carry the router's version, its data version and the moment
 *   they were computed: the same voyage routed on two servers never matched;
 * - a stay's zone, `Europe/Amsterdam` on one side and `Europe/Berlin` on the other, with the same
 *   offset on the stay's dates — the instants are identical.
 *
 * Nothing here reads the database.
 */

/** Lines are compared to about a metre: a re-encoded coordinate is not a different line. */
const COORD_DECIMALS = 5;
/** Two computed leg distances this close are one distance (router or data versions moved). */
const LEG_DISTANCE_TOLERANCE_KM = 1;
const LEG_DISTANCE_TOLERANCE_SHARE = 0.02;

const isEmpty = (v: unknown): boolean => v === null || v === undefined || v === "";

const TIME_OF_DAY = new Set(["minute", "second", "hour", "exact", "time"]);
const DAY_ONLY = new Set(["day", "date"]);

/** A precision's class: an empty one with a timestamp is a time of day. */
export function precisionClass(precision: unknown): "time" | "day" | "coarse" {
  if (typeof precision !== "string" || precision === "") return "time";
  const p = precision.toLowerCase();
  if (TIME_OF_DAY.has(p)) return "time";
  if (DAY_ONLY.has(p)) return "day";
  return "coarse";
}

/** The precision fields of the time groups that carry one (instant first, precision second). */
const TIME_PRECISION: Partial<Record<ShareEntity, Readonly<Record<string, string>>>> = {
  flight: { departureTime: "depPrecision", arrivalTime: "arrPrecision" },
  rail: { departureTime: "depPrecision", arrivalTime: "arrPrecision" },
  bus: { departureTime: "depPrecision", arrivalTime: "arrPrecision" },
  ferry: { departureTime: "depPrecision", arrivalTime: "arrPrecision" },
  rental: {
    pickupTime: "pickupPrecision",
    returnTime: "returnPrecision",
    actualPickupTime: "actualPickupPrecision",
    actualReturnTime: "actualReturnPrecision",
  },
};

/** Precision fields whose difference means nothing for the pair: same instant, same class. */
function equalPrecisions(entity: ShareEntity, here: FactRecord, there: FactRecord): Set<string> {
  const out = new Set<string>();
  for (const [instant, precision] of Object.entries(TIME_PRECISION[entity] ?? {})) {
    if (isEmpty(here[instant]) || !sameFact(here[instant], there[instant])) continue;
    if (precisionClass(here[precision]) === precisionClass(there[precision])) out.add(precision);
  }
  return out;
}

/** A value with every number rounded to `COORD_DECIMALS`: how a line is compared. */
function rounded(value: unknown): unknown {
  if (typeof value === "number") return Number(value.toFixed(COORD_DECIMALS));
  if (Array.isArray(value)) return value.map(rounded);
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, rounded(v)])
    );
  }
  return value;
}

/** A computed leg's quality class from its method: drawn, routed or a straight estimate. */
export function legClass(method: unknown): "drawn" | "routed" | "straight" {
  const m = typeof method === "string" ? method.toLowerCase() : "";
  if (m === "manual_polyline" || m === "manual") return "drawn";
  if (m === "haversine" || m === "direct" || m === "straight" || m === "") return "straight";
  return "routed";
}

const LEG_RANK = { drawn: 3, routed: 2, straight: 1 } as const;

interface LegContent {
  from: unknown;
  to: unknown;
  km: number | null;
  cls: keyof typeof LEG_RANK;
}

function legContent(legs: unknown): LegContent[] | null {
  if (!Array.isArray(legs)) return null;
  return legs.map((leg) => {
    const l = (leg ?? {}) as Record<string, unknown>;
    return {
      from: l.fromPortId,
      to: l.toPortId,
      km: typeof l.distanceKm === "number" ? l.distanceKm : null,
      cls: legClass(l.method),
    };
  });
}

const closeKm = (a: number | null, b: number | null): boolean =>
  a === null || b === null
    ? a === b
    : Math.abs(a - b) <=
      Math.max(LEG_DISTANCE_TOLERANCE_KM, LEG_DISTANCE_TOLERANCE_SHARE * Math.max(a, b));

/**
 * Two lists of computed legs compared by content: the port sequence, each leg's quality class and
 * its distance within the tolerance. Ids, ordinals, router and data versions, the confidence label
 * and the moment of computation are not the voyage.
 */
export function sameLegs(a: unknown, b: unknown): boolean {
  const x = legContent(a);
  const y = legContent(b);
  if (!x || !y || x.length !== y.length) return false;
  return x.every(
    (l, i) =>
      sameFact(l.from, y[i]?.from) &&
      sameFact(l.to, y[i]?.to) &&
      l.cls === y[i]?.cls &&
      closeKm(l.km, y[i]?.km ?? null)
  );
}

/**
 * Which side's legs are better when the port sequence is the same and only the class differs:
 * the side with no leg worse and at least one leg better. Null otherwise.
 */
export function betterLegs(a: unknown, b: unknown): "here" | "there" | null {
  const x = legContent(a);
  const y = legContent(b);
  if (!x || !y || x.length !== y.length || x.length === 0) return null;
  let here = 0;
  let there = 0;
  for (const [i, l] of x.entries()) {
    const o = y[i] as LegContent;
    if (!sameFact(l.from, o.from) || !sameFact(l.to, o.to)) return null;
    if (LEG_RANK[l.cls] > LEG_RANK[o.cls]) here += 1;
    else if (LEG_RANK[l.cls] < LEG_RANK[o.cls]) there += 1;
    // Equal rank, another distance: a real difference the better legs elsewhere must not settle.
    else if (!closeKm(l.km, o.km)) return null;
  }
  if (here > 0 && there === 0) return "here";
  if (there > 0 && here === 0) return "there";
  return null;
}

/** Hand-drawn cruise lines compared to the metre, in the order the legs give them. */
const sameLines = (a: unknown, b: unknown): boolean => sameFact(rounded(a), rounded(b));

/** Line facts compared by rounded content rather than bytes, per type. */
export const LINE_FACTS: Partial<Record<ShareEntity, readonly string[]>> = {
  flight: ["actualRoute"],
  rail: ["geometry"],
  bus: ["geometry"],
  ferry: ["geometry"],
  cruise: ["legRoutes"],
  roadtrip: ["routeLegs"],
  tour: ["routeLegs", "tracks"],
};

/**
 * The differing facts of a pair that differ only in form, never in meaning: dropped before the
 * dry run, the settle step and the bulk link see them.
 */
export function formOnlyDifferences(
  entity: ShareEntity,
  fields: readonly string[],
  here: FactRecord,
  there: FactRecord
): Set<string> {
  const out = equalPrecisions(entity, here, there);
  // The same house geocoded on two servers (rc.52): metres apart, a qualified city, a gap.
  for (const f of fields) if (isHouseFact(entity, f) && sameHouse(here[f], there[f])) out.add(f);
  for (const f of LINE_FACTS[entity] ?? [])
    if (fields.includes(f) && sameLines(here[f], there[f])) out.add(f);
  if (entity === "cruise" && fields.includes("legs") && sameLegs(here.legs, there.legs))
    out.add("legs");
  return out;
}

/* ---------------------------------------------------------------------------------------------- */
/* Stay zones                                                                                     */
/* ---------------------------------------------------------------------------------------------- */

const NOON_MS = 12 * 3_600_000;

const asMs = (v: unknown): number | null => {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.getTime();
  if (typeof v === "string" && v !== "") {
    const t = Date.parse(v);
    return Number.isNaN(t) ? null : t;
  }
  return null;
};

/** The moments a stay's zone is read at: its instants, else its days at noon. */
function stayMoments(facts: FactRecord): number[] {
  const at = [facts.checkInAt, facts.checkOutAt].map(asMs).filter((t): t is number => t !== null);
  if (at.length > 0) return at;
  return [facts.checkInDate ?? facts.checkIn, facts.checkOutDate ?? facts.checkOut]
    .map(asMs)
    .filter((t): t is number => t !== null)
    .map((t) => Math.floor(t / 86_400_000) * 86_400_000 + NOON_MS);
}

/** Whether two zones give the same offset at every moment of the stay (and there is one). */
export function sameOffsetDuringStay(
  zoneA: unknown,
  zoneB: unknown,
  here: FactRecord,
  there: FactRecord
): boolean {
  if (typeof zoneA !== "string" || typeof zoneB !== "string") return false;
  const moments = [...stayMoments(here), ...stayMoments(there)];
  if (moments.length === 0) return false;
  return moments.every((t) => {
    const a = offsetMsAt(t, zoneA);
    return a !== null && a === offsetMsAt(t, zoneB);
  });
}

const coordinate = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

/** The zone of the lodging's coordinates (either side's house), or null when none is known. */
function lodgingZone(here: FactRecord, there: FactRecord): string | null {
  for (const facts of [here, there]) {
    const house = (facts.lodging ?? null) as { lat?: unknown; lon?: unknown } | null;
    const lat = coordinate(house?.lat);
    const lon = coordinate(house?.lon);
    if (lat === null || lon === null) continue;
    try {
      const zone = zoneOf({ lat, lon });
      if (zone) return zone;
    } catch (error) {
      // The lookup cannot run: no side is preferred, both zones are kept (the else branch).
      logger.warn({ err: error }, "link: zone lookup unavailable while comparing stay zones");
      return null;
    }
  }
  return null;
}

/**
 * Two stay zones that give the same offset over the stay: the side whose zone matches the
 * lodging's coordinates is better; null when neither (or both) does, which keeps both.
 */
export function betterStayZone(here: FactRecord, there: FactRecord): "here" | "there" | null {
  const zone = lodgingZone(here, there);
  if (!zone) return null;
  const h = here.stayZone === zone;
  const t = there.stayZone === zone;
  if (h === t) return null;
  return h ? "here" : "there";
}
