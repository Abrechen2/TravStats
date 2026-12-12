import { toLocal } from "../../../shared/time/instant";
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
];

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
function wallInstant(f: EndFacts): { utc: Date | null; ambiguous: boolean } | undefined {
  if (!f.tagged || !f.stored || !f.zone) return { utc: f.stored, ambiguous: false };
  const r = wallToInstant(f.stored.toISOString().slice(0, 19), f.zone);
  return r ? { utc: r.utc, ambiguous: r.ambiguous } : undefined;
}

interface Reading {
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

function wallOption(f: EndFacts[], dep: Date | null, arr: Date | null): ChoiceOption {
  const values: Columns = {};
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
    key: "reading:wall",
    zone: f[0].zone as string,
    gap: null,
    reading: "wall",
    values,
    sample: { before: local(f[0].stored, "UTC"), after: local(dep, f[0].zone) },
  };
}

function utcOption(f: EndFacts[]): ChoiceOption {
  const values: Columns = {};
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

/**
 * The review row of one legacy-tagged flight, or null when no end carries the tag. Without both
 * zones it is listed only; otherwise it is an `ask` with the readings that can be built.
 */
export function legacyFlightCandidate(
  r: Row,
  catalogue: Map<string, string>,
  documents: readonly LegacyDocument[]
): Candidate | null {
  if (!isLegacy(r)) return null;
  const f = [factsOf(r, "dep", catalogue), factsOf(r, "arr", catalogue)];
  const km = greatCircleKm(r);
  const before: Columns = Object.fromEntries(
    LEGACY_TOUCHED.map((k) => [k, col(r[k as keyof Row] as Date | string | null)])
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
  const wallSample = { before: local(f[0].stored ?? f[1].stored, "UTC"), after: null };
  if (!f[0].zone || !f[1].zone) {
    return { ...base, action: "report", zone: null, sample: wallSample, evidence: null };
  }
  const [wDep, wArr] = [wallInstant(f[0]), wallInstant(f[1])];
  const wallOk = wDep !== undefined && wArr !== undefined;
  const asUtc = readingOf(r.departureTime, r.arrivalTime, f, km);
  const asWall = wallOk ? readingOf(wDep.utc, wArr.utc, f, km) : null;
  const options = [...(wallOk ? [wallOption(f, wDep.utc, wArr.utc)] : []), utcOption(f)];
  return {
    ...base,
    action: "ask",
    zone: f[0].zone,
    sample: wallSample,
    options,
    evidence: {
      zones: { dep: f[0].zone, arr: f[1].zone },
      tagged: { dep: f[0].tagged, arr: f[1].tagged },
      stored: { dep: local(f[0].stored, "UTC"), arr: local(f[1].stored, "UTC") },
      km: km === null ? null : Math.round(km),
      typicalHours:
        km === null
          ? null
          : { min: Math.round((km / 1000) * 10) / 10, max: Math.round((km / 250 + 1.5) * 10) / 10 },
      wall: asWall,
      wallGap: !wallOk,
      wallAmbiguous: Boolean(wDep?.ambiguous || wArr?.ambiguous),
      utc: asUtc,
      documents,
    },
  };
}
