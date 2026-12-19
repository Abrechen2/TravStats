import { prisma, type DbTransaction } from "../../../db";
import { legacyDayOf, startOfDayAt } from "../../../shared/time/legacyValues";
import { wrappedPlace } from "../../timeMigration/tripStops";
import { col, localMinute, probeZone, utcDays, type ProbeResult } from "../resolve";
import { forcedProbe, withOptions } from "../options";
import type {
  Candidate,
  Columns,
  DomainWriter,
  JudgeOpts,
  ZoneCompletionException,
} from "../types";
import {
  borderConflict,
  firstFailure,
  invertsSpan,
  noPlace,
  readWall,
  reported,
  wallOf,
  type Base,
} from "./judge";

/**
 * Trip stops (not trips: a trip carries days only). Two kinds share the table, as in phase 3b:
 *
 * - a timeline stop: `startDate`/`endDate` are its wall clock stored as fake UTC (schema doc), so
 *   the instants are rebuilt from exactly those clocks — `wall_clock`, precision `minute`;
 * - a roadtrip station (`domain = "roadtrip"`): dated by the DAY it was slept at — `date_only`,
 *   the instant that day begins at the station, precision `day`. A legacy anchor between 10:00
 *   and 11:59 UTC names no day for sure and is reported.
 *
 * The zone comes from the stop's coordinates, else from the entry it wraps. A stored instant
 * that the legacy column does not reproduce is a classification conflict; the legacy columns are
 * never written.
 */

const SELECT = {
  id: true,
  tripId: true,
  routeId: true,
  domain: true,
  sourceId: true,
  lat: true,
  lon: true,
  startDate: true,
  endDate: true,
  startUtc: true,
  endUtc: true,
  stopZone: true,
  precision: true,
  updatedAt: true,
  trip: { select: { userId: true } },
  route: { select: { userId: true } },
} as const;

type Row = {
  id: string;
  tripId: string | null;
  routeId: string | null;
  domain: string | null;
  sourceId: string | null;
  lat: number | null;
  lon: number | null;
  startDate: Date | null;
  endDate: Date | null;
  startUtc: Date | null;
  endUtc: Date | null;
  stopZone: string | null;
  precision: string | null;
  updatedAt: Date;
  trip: { userId: string } | null;
  route: { userId: string } | null;
};

const TOUCHED = ["stopZone", "startUtc", "endUtc", "precision"] as const;

type Wrapped = { lat: number | null; lon: number | null } | null;

/** The wrapped entry's position, when the stop's zone would come from it. */
async function wrappedOf(r: Row): Promise<Wrapped> {
  const own =
    typeof r.lat === "number" && typeof r.lon === "number" && !(r.lat === 0 && r.lon === 0);
  return own || !r.sourceId ? null : wrappedPlace(r.sourceId);
}

/** `wrapped` is part of the witness: a moved wrapped entry invalidates the reviewed proposal. */
function snapshotOf(r: Row, wrapped: Wrapped): Columns {
  return {
    wrappedLat: wrapped?.lat ?? null,
    wrappedLon: wrapped?.lon ?? null,
    domain: r.domain,
    sourceId: r.sourceId,
    lat: r.lat,
    lon: r.lon,
    startDate: col(r.startDate),
    endDate: col(r.endDate),
    startUtc: col(r.startUtc),
    endUtc: col(r.endUtc),
    stopZone: r.stopZone,
    precision: r.precision,
    updatedAt: col(r.updatedAt),
  };
}

type Reading =
  | { ok: true; utc: Date | null; ambiguous: boolean }
  | { ok: false; exception: ZoneCompletionException };

/** A station day: the instant it begins at the station, or why it cannot be named. */
function readDay(anchor: Date | null, stored: Date | null, zone: string): Reading {
  if (!anchor)
    return stored
      ? { ok: false, exception: "classification_conflict" }
      : { ok: true, utc: null, ambiguous: false };
  const day = legacyDayOf(anchor);
  if (day.ambiguous) return { ok: false, exception: "day_anchor_ambiguous" };
  const utc = startOfDayAt(day.day, zone);
  if (stored && stored.getTime() !== utc.getTime()) {
    return { ok: false, exception: "classification_conflict" };
  }
  return { ok: true, utc, ambiguous: false };
}

function probeStop(r: Row, wrapped: Wrapped): ProbeResult {
  const own = probeZone({ lat: r.lat, lon: r.lon });
  if (own.kind !== "none" || !wrapped) return own;
  return probeZone(wrapped);
}

async function candidateOf(r: Row, opts: JudgeOpts = {}): Promise<Candidate | null> {
  const userId = r.trip?.userId ?? r.route?.userId;
  if (!userId) return null;
  const station = r.domain === "roadtrip";
  const hasTime = Boolean(r.startDate || r.endDate);
  const wrapped = await wrappedOf(r);
  const base: Base = {
    domain: "trip_stops",
    rowId: r.id,
    part: "row",
    userId,
    snapshot: snapshotOf(r, wrapped),
    before: {
      stopZone: r.stopZone,
      startUtc: col(r.startUtc),
      endUtc: col(r.endUtc),
      precision: r.precision,
    },
    days: utcDays([r.startDate, r.endDate]),
    link: r.tripId ? `/trips/${r.tripId}` : null,
  };
  const classification = !hasTime ? "no_time" : station ? "date_only" : "wall_clock";
  const shown = station ? (r.startDate?.toISOString().slice(0, 10) ?? null) : wallOf(r.startDate);
  const probe = forcedProbe(opts) ?? probeStop(r, wrapped);
  if (probe.kind === "none") return noPlace(base);
  if (probe.kind === "conflict") return borderConflict(base, classification, probe, shown);
  const zone = probe.zone;
  const read = (anchor: Date | null, stored: Date | null): Reading =>
    station ? readDay(anchor, stored, zone) : readWall(anchor, stored, zone, opts.gap);
  const start = read(r.startDate, r.startUtc);
  const end = read(r.endDate, r.endUtc);
  const failure =
    firstFailure([start, end]) ??
    (start.ok && end.ok && invertsSpan(start.utc, end.utc) ? "classification_conflict" : null);
  if (failure || !start.ok || !end.ok) {
    const cls = failure === "classification_conflict" ? "unknown" : classification;
    return reported(
      base,
      cls,
      failure ?? "classification_conflict",
      zone,
      { before: shown, after: null },
      probe.source
    );
  }
  const precision = !hasTime ? r.precision : station ? "day" : "minute";
  const firstUtc = start.utc ?? end.utc;
  const after = station
    ? firstUtc
      ? (localMinute(firstUtc, zone)?.slice(0, 10) ?? null)
      : null
    : localMinute(firstUtc, zone);
  return {
    ...base,
    classification,
    action: "write",
    exception: start.ambiguous || end.ambiguous ? "repeated_hour" : null,
    zone,
    zoneSource: probe.source,
    candidates: [],
    proposal: { stopZone: zone, startUtc: col(start.utc), endUtc: col(end.utc), precision },
    sample: { before: shown, after },
  };
}

export async function tripStopCandidates(userId: string): Promise<Candidate[]> {
  const rows: Row[] = await prisma.tripStop.findMany({
    where: { stopZone: null, OR: [{ trip: { userId } }, { route: { userId } }] },
    select: SELECT,
    orderBy: { id: "asc" },
  });
  const out: Candidate[] = [];
  for (const r of rows) {
    const c = await withOptions((o) => candidateOf(r, o));
    if (c) out.push(c);
  }
  return out;
}

const toData = (values: Columns) =>
  Object.fromEntries(
    TOUCHED.map((k) => {
      const v = values[k];
      if (k === "startUtc" || k === "endUtc")
        return [k, typeof v === "string" ? new Date(v) : null];
      return [k, v];
    })
  );

export const tripStopWriter: DomainWriter = {
  marksDaysItself: false,
  async snapshot(tx: DbTransaction, rowId: string) {
    const r = await tx.tripStop.findUnique({ where: { id: rowId }, select: SELECT });
    return r ? snapshotOf(r, await wrappedOf(r)) : null;
  },
  async apply(tx: DbTransaction, rowId: string, _part: string, values: Columns) {
    // share-exempt: each account confirms its own copies; no write into another account
    const r = await tx.tripStop.updateMany({
      where: { id: rowId, stopZone: null },
      data: toData(values),
    });
    return r.count;
  },
  async restore(tx: DbTransaction, rowId: string, _part: string, before: Columns, zone: string) {
    // share-exempt: zone completion undo, the account's own rows only
    const r = await tx.tripStop.updateMany({
      where: { id: rowId, stopZone: zone },
      data: toData(before),
    });
    return r.count;
  },
};
