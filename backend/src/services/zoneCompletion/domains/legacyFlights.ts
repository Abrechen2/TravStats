import { toInstant, toLocal, type Fold } from "../../../shared/time/instant";
import { flightEndPlace } from "../../timeMigration/flights";
import { wallToInstant } from "../gap";
import { col, probeZone, utcDays } from "../resolve";
import type { Candidate, ChoiceOption, Columns } from "../types";
import { greatCircleKm, plausibleHours, snapshotOf, type End, type Row } from "./flightShared";

/**
 * "Altmarke-Flüge" (owner, 2026-12-12): a flight tagged `LEGACY_FAKE_UTC` on either end. The tag
 * is unreliable — `scripts/backfillTimeSemantics.ts` converted some rows and kept it — so the
 * stored value may be a wall clock at the airport OR already the real instant. The job never
 * decides: the card shows both readings side by side (local times, the flight time each reading
 * gives against what the distance allows, the attached original documents) and the account picks
 * per flight.
 *
 * - `reading:wall` — the stored value is the airport's wall clock: it is rewritten to the real
 *   instant, the local time stays exactly what it showed, the tag becomes `UTC` and a missing
 *   zone is filled with the zone the conversion used;
 * - `reading:utc` — the stored value is already the real instant: only the tag becomes `UTC`.
 *
 * A wall clock the zone skipped offers no wall reading; an end without a zone offers nothing.
 */

export const LEGACY = "LEGACY_FAKE_UTC";
export const LEGACY_PART = "semantics";

const TIME = { dep: "departureTime", arr: "arrivalTime" } as const;
const TAG = { dep: "depTimeSemantics", arr: "arrTimeSemantics" } as const;
const ZONE = { dep: "depTimezone", arr: "arrTimezone" } as const;
/** Every column the review may write; the before-image keeps all of them. */
export const LEGACY_TOUCHED = [
  ...Object.values(TIME),
  ...Object.values(TAG),
  ...Object.values(ZONE),
  "timeUnconfirmed",
];

/** A flight of the same number and route whose stored times are reliable: the schedule's witness. */
export interface SiblingFlight {
  day: string;
  /** The sibling's departure as `HH:MM` UTC. */
  depUtc: string;
}

export interface LegacyDocument {
  id: string;
  name: string | null;
  url: string;
}

interface EndFacts {
  end: End;
  tagged: boolean;
  stored: Date | null;
  zone: string | null;
  storedZone: string | null;
}

const isLegacy = (r: Row): boolean =>
  (r.depTimeSemantics === LEGACY && r.departureTime !== null) ||
  (r.arrTimeSemantics === LEGACY && r.arrivalTime !== null);

function factsOf(r: Row, end: End, catalogue: Map<string, string>): EndFacts {
  const storedZone = end === "dep" ? r.depTimezone : r.arrTimezone;
  const stored = end === "dep" ? r.departureTime : r.arrivalTime;
  const probe = probeZone(flightEndPlace(r, end, catalogue), stored ? [stored] : []);
  return {
    end,
    tagged: (end === "dep" ? r.depTimeSemantics : r.arrTimeSemantics) === LEGACY,
    stored,
    storedZone,
    zone: storedZone ?? (probe.kind === "zone" ? probe.zone : null),
  };
}

const local = (at: Date | null, zone: string | null): string | null =>
  at && zone ? toLocal(at, zone).local.slice(0, 16) : null;

/** The real instant of one end under the wall reading; undefined when the zone skipped it. */
type WallEnd = { utc: Date | null; ambiguous: boolean } | undefined;
function wallInstant(f: EndFacts): WallEnd {
  if (!f.tagged || !f.stored || !f.zone) return { utc: f.stored, ambiguous: false };
  const r = wallToInstant(f.stored.toISOString().slice(0, 19), f.zone);
  return r ? { utc: r.utc, ambiguous: r.ambiguous } : undefined;
}

/** The SECOND occurrence of an end's repeated wall clock; the end itself when it is not repeated. */
function laterInstant(f: EndFacts, wall: { utc: Date | null; ambiguous: boolean }): Date | null {
  if (!wall.ambiguous || !f.stored || !f.zone) return wall.utc;
  return toInstant(f.stored.toISOString().slice(0, 19), f.zone, { fold: "later" }).utc;
}

export interface Reading {
  dep: string | null;
  arr: string | null;
  /** Flight time this reading gives, in hours; null without both times. */
  hours: number | null;
  /** Whether that time fits the distance; null when there is no distance to judge by. */
  plausible: boolean | null;
}

function readingOf(dep: Date | null, arr: Date | null, f: EndFacts[], km: number | null): Reading {
  const hours =
    dep && arr ? Math.round(((arr.getTime() - dep.getTime()) / 3_600_000) * 100) / 100 : null;
  return {
    dep: local(dep, f[0].zone),
    arr: local(arr, f[1].zone),
    hours,
    plausible: hours === null || km === null ? null : plausibleHours(km, hours),
  };
}

/** `HH:MM` of a stored instant within 10 minutes of the sibling's departure clock. */
function sameClock(siblingUtc: string, stored: Date | null): boolean {
  if (!stored) return false;
  const [h, m] = siblingUtc.split(":").map(Number);
  const diff = Math.abs(h * 60 + m - (stored.getUTCHours() * 60 + stored.getUTCMinutes()));
  return Math.min(diff, 1440 - diff) <= 10;
}

export type Verdict = "wall" | "utc";
/** Why a flight gets the reading it gets without a pick; the card says it in words. */
export type Basis = "document" | "sibling" | "flightTime" | "batch" | "gap" | "reversed" | "kept";

interface Readings {
  f: EndFacts[];
  km: number | null;
  wallGap: boolean;
  /** The wall answers, best first; empty while an end's clock does not exist in its zone. */
  walls: WallPick[];
  /** An end's clock falls in the repeated autumn hour. */
  repeated: boolean;
  asWall: Reading | null;
  asUtc: Reading;
}

/** One wall answer: the pass of each end's repeated hour it takes, and the instants that gives. */
interface WallPick {
  depFold: Fold;
  arrFold: Fold;
  /** Which ends are in the repeated hour at all. */
  depRepeated: boolean;
  arrRepeated: boolean;
  dep: Date | null;
  arr: Date | null;
}

/**
 * Every wall answer of one flight. An end whose clock falls in the repeated autumn hour can be on
 * either pass, and the two ends are independent: 02:45 before the change and 02:40 after it is a
 * 55-minute flight, which neither "both first" nor "both second" gives (forgejo#447). Discard all
 * reversed spans. If no reading survives, report the flight for manual correction.
 */
function wallPicks(f: EndFacts[], wDep: WallEnd, wArr: WallEnd): WallPick[] {
  const folds = (w: NonNullable<WallEnd>): Fold[] =>
    w.ambiguous ? ["earlier", "later"] : ["earlier"];
  const at = (e: EndFacts, w: NonNullable<WallEnd>, fold: Fold) =>
    fold === "later" ? laterInstant(e, w) : w.utc;
  const all: WallPick[] = [];
  for (const depFold of folds(wDep!))
    for (const arrFold of folds(wArr!)) {
      all.push({
        depFold,
        arrFold,
        depRepeated: wDep!.ambiguous,
        arrRepeated: wArr!.ambiguous,
        dep: at(f[0], wDep!, depFold),
        arr: at(f[1], wArr!, arrFold),
      });
    }
  return all.filter((p) => !p.dep || !p.arr || p.arr >= p.dep);
}

/** Both readings of one flight, or null while an end has no zone (nothing can be read then). */
function readingsOf(r: Row, catalogue: Map<string, string>): Readings | null {
  const f = [factsOf(r, "dep", catalogue), factsOf(r, "arr", catalogue)];
  if (!f[0].zone || !f[1].zone) return null;
  const km = greatCircleKm(r);
  const [wDep, wArr] = [wallInstant(f[0]), wallInstant(f[1])];
  const walls = wDep !== undefined && wArr !== undefined ? wallPicks(f, wDep, wArr) : [];
  return {
    f,
    km,
    wallGap: wDep === undefined || wArr === undefined,
    walls,
    repeated: Boolean(wDep?.ambiguous || wArr?.ambiguous),
    asWall: walls.length > 0 ? readingOf(walls[0].dep, walls[0].arr, f, km) : null,
    asUtc: readingOf(r.departureTime, r.arrivalTime, f, km),
  };
}

/** The reading the flight time ALONE decides (exactly one fits the distance); else null. */
function flightTimeVerdict(x: Readings): Verdict | null {
  if (x.asWall?.plausible === false && x.asUtc.plausible === true) return "utc";
  if (x.asWall?.plausible === true && x.asUtc.plausible === false) return "wall";
  return null;
}

/** Legacy flights of one source and one creation day came in together and share a reading. */
export const batchKeyOf = (r: Row): string =>
  `${r.dataSource ?? ""}|${r.createdAt.toISOString().slice(0, 10)}`;

/**
 * The reading each import batch shows: what its flights with a decisive flight time agree on
 * (a flight across zones tells wall clocks from instants). A batch with none, or whose decisive
 * flights disagree, has no reading.
 */
export function batchVerdicts(
  rows: readonly Row[],
  catalogue: Map<string, string>
): Map<string, Verdict | null> {
  const seen = new Map<string, Set<Verdict>>();
  for (const r of rows.filter(isLegacy)) {
    const x = readingsOf(r, catalogue);
    const v = x ? flightTimeVerdict(x) : null;
    const set = seen.get(batchKeyOf(r)) ?? new Set<Verdict>();
    if (v) set.add(v);
    seen.set(batchKeyOf(r), set);
  }
  return new Map([...seen].map(([k, set]) => [k, set.size === 1 ? [...set][0] : null]));
}

/** The clock a reading gives the departure, `HH:MM`. */
const clockOf = (r: Reading | null): string | null => r?.dep?.slice(11, 16) ?? null;

/**
 * The reading the filed documents decide: they print the departure clock of exactly one reading.
 * Both or neither: no verdict (`conflict` when they print clocks but none is a reading's).
 */
function documentVerdict(x: Readings, clocks: readonly string[]): Verdict | null {
  const [wall, utc] = [clockOf(x.asWall), clockOf(x.asUtc)];
  const [w, u] = [wall !== null && clocks.includes(wall), utc !== null && clocks.includes(utc)];
  if (w && !u) return "wall";
  if (u && !w) return "utc";
  return null;
}

/**
 * What a flight gets when the account does not pick (owner, 2026-12-13: nobody reads 155 rows),
 * strongest evidence first:
 *  0. a filed document prints the departure clock of exactly one reading;
 *  1. a reliable flight of the same number and route departs at this stored clock in UTC;
 *  2. exactly one reading fits the distance;
 *  3. the flight's import batch shows one reading;
 *  4. otherwise the displayed local time is kept (`wall`): a stored time never shifts on a guess.
 */
function defaultOf(
  x: Readings,
  siblingAgrees: boolean,
  batch: Verdict | null,
  document: Verdict | null
): { key: "reading:wall" | "reading:utc"; basis: Basis } {
  if (x.wallGap) return { key: "reading:utc", basis: "gap" };
  if (!x.walls.length) return { key: "reading:utc", basis: "reversed" };
  if (document) return { key: `reading:${document}`, basis: "document" };
  if (siblingAgrees) return { key: "reading:utc", basis: "sibling" };
  const own = flightTimeVerdict(x);
  if (own) return { key: `reading:${own}`, basis: "flightTime" };
  if (batch) return { key: `reading:${batch}`, basis: "batch" };
  return { key: "reading:wall", basis: "kept" };
}

/** A hand-typed entry at a round clock time with no arrival: a placeholder, not a reading. */
const isPlaceholder = (r: Row): boolean =>
  r.dataSource === "manual" &&
  r.departureTime !== null &&
  r.arrivalTime === null &&
  r.departureTime.getUTCMinutes() === 0;

/** The key of a wall answer: the bare key for the first pass, a suffix for any other pass. */
function wallKey(p: WallPick, repeated: boolean): string {
  const later = (fold: Fold, repeatedEnd: boolean) => repeatedEnd && fold === "later";
  const depLater = later(p.depFold, p.depRepeated);
  const arrLater = later(p.arrFold, p.arrRepeated);
  if (!repeated || (!depLater && !arrLater)) return "reading:wall";
  // "later" names the second pass of every end that has one; a mix names the end.
  if ((depLater || !p.depRepeated) && (arrLater || !p.arrRepeated))
    return "reading:wall|fold:later";
  return depLater ? "reading:wall|fold:dep-later" : "reading:wall|fold:arr-later";
}

function wallOption(
  f: EndFacts[],
  pick: WallPick,
  /** Whether an end is in the repeated hour: only then the answer names its pass. */
  repeated: boolean
): ChoiceOption {
  const { dep, arr, depFold, arrFold } = pick;
  // A reading the account picked itself is its word: the flight is no longer unconfirmed.
  const values: Columns = { timeUnconfirmed: false };
  for (const [e, at] of [
    [f[0], dep],
    [f[1], arr],
  ] as const) {
    if (!e.tagged) continue;
    values[TIME[e.end]] = col(at);
    values[TAG[e.end]] = "UTC";
    if (!e.storedZone) values[ZONE[e.end]] = e.zone;
  }
  return {
    key: wallKey(pick, repeated),
    zone: f[0].zone as string,
    gap: null,
    reading: "wall",
    ...(repeated ? { fold: depFold === "later" || arrFold === "later" ? "later" : "earlier" } : {}),
    values,
    sample: { before: local(f[0].stored, "UTC"), after: local(dep, f[0].zone) },
  };
}

function utcOption(f: EndFacts[]): ChoiceOption {
  const values: Columns = { timeUnconfirmed: false };
  for (const e of f) if (e.tagged) values[TAG[e.end]] = "UTC";
  return {
    key: "reading:utc",
    zone: f[0].zone as string,
    gap: null,
    reading: "utc",
    values,
    sample: { before: local(f[0].stored, "UTC"), after: local(f[0].stored, f[0].zone) },
  };
}

const routeOf = (r: Row) => ({
  flightNumber: r.flightNumber,
  dep: { iata: r.depIata, name: r.depName },
  arr: { iata: r.arrIata, name: r.arrName },
});

/**
 * The review row of one legacy-tagged flight, or null when no end carries the tag. It is an
 * `ask` only to keep the readings pickable; `evidence.defaultKey` is what a confirmation writes
 * for it, and `unverified` is always true — no stored fact proves the time (LH2192, 2026-12-13,
 * was wrong under BOTH readings). A placeholder or a flight without both zones is listed only.
 */
export function legacyFlightCandidate(
  r: Row,
  catalogue: Map<string, string>,
  documents: readonly LegacyDocument[] = [],
  siblings: readonly SiblingFlight[] = [],
  batch: Verdict | null = null,
  documentClocks: readonly string[] = []
): Candidate | null {
  if (!isLegacy(r)) return null;
  const before: Columns = Object.fromEntries(
    LEGACY_TOUCHED.map((k) => [k, col(r[k as keyof Row] as Date | string | boolean | null)])
  );
  const base = {
    domain: "flights" as const,
    rowId: r.id,
    part: LEGACY_PART,
    userId: r.userId,
    snapshot: snapshotOf(r),
    before,
    days: utcDays([r.departureTime, r.arrivalTime]),
    link: `/flights/${r.id}`,
    classification: "legacy_fake_utc" as const,
    exception: "legacy_fake_utc" as const,
    zoneSource: null,
    candidates: [] as string[],
    proposal: null,
  };
  const shown = local(r.departureTime ?? r.arrivalTime, "UTC");
  const listed = (extra: Record<string, unknown>): Candidate => ({
    ...base,
    action: "report",
    zone: null,
    sample: { before: shown, after: null },
    evidence: { route: routeOf(r), unverified: true, documents, ...extra },
  });
  if (isPlaceholder(r)) return listed({ placeholder: true });
  const x = readingsOf(r, catalogue);
  if (!x) return listed({ noZone: true });
  const { f, km, wallGap, walls: picks, repeated: wallAmbiguous, asWall, asUtc } = x;
  // A clock in the repeated hour names two instants: every pass is offered, the first keeps the
  // key a default names (forgejo#446 finding 5).
  const walls = picks.map((p) => wallOption(f, p, wallAmbiguous));
  const utcValid = !r.departureTime || !r.arrivalTime || r.arrivalTime >= r.departureTime;
  const options = utcValid ? [...walls, utcOption(f)] : walls;
  if (!options.length)
    return { ...listed({ invalidSpan: true }), exception: "classification_conflict" };
  const matching = siblings.filter((sib) => sameClock(sib.depUtc, r.departureTime));
  const { key: defaultKey, basis } = defaultOf(
    x,
    matching.length > 0,
    batch,
    documentVerdict(x, documentClocks)
  );
  const key = options.find((o) => o.key === defaultKey)?.key ?? options[0].key;
  const shownClocks = [clockOf(asWall), clockOf(asUtc)];
  const documentsContradict =
    documentClocks.length > 0 && !shownClocks.some((c) => c !== null && documentClocks.includes(c));
  return {
    ...base,
    action: "ask",
    zone: f[0].zone,
    sample: { before: shown, after: null },
    options,
    evidence: {
      route: routeOf(r),
      defaultKey: key,
      basis,
      /**
       * A default without a document or a schedule witness is marked on the flight — and so is
       * one in a repeated hour, which no witness can place on either of its two instants.
       */
      unconfirmedByDefault:
        key !== defaultKey || wallAmbiguous || (basis !== "document" && basis !== "sibling"),
      unverified: true,
      siblings: matching.slice(0, 3),
      zones: { dep: f[0].zone, arr: f[1].zone },
      tagged: { dep: f[0].tagged, arr: f[1].tagged },
      stored: { dep: local(f[0].stored, "UTC"), arr: local(f[1].stored, "UTC") },
      km: km === null ? null : Math.round(km),
      typicalHours:
        km === null
          ? null
          : { min: Math.round((km / 1000) * 10) / 10, max: Math.round((km / 250 + 1.5) * 10) / 10 },
      wall: asWall,
      wallGap,
      wallAmbiguous,
      utc: asUtc,
      documents,
      documentClocks,
      documentsContradict,
    },
  };
}
