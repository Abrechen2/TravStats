import { prisma, type DbTransaction } from "../../../db";
import { col, localMinute, probeZone, utcDays } from "../resolve";
import { forcedProbe, withOptions } from "../options";
import type { Candidate, Columns, DomainWriter, JudgeOpts } from "../types";
import {
  borderConflict,
  firstFailure,
  gapInvertsSpan,
  noPlace,
  readWall,
  reported,
  wallOf,
  type Base,
} from "./judge";

/**
 * Cruise stops. `arrivalTime`/`departureTime` are the PORT's wall clock stored as if it were UTC
 * (schema doc, ADR 0002 phase 2), so they are `wall_clock` by definition: with the port's zone the
 * real instants are rebuilt from exactly those clocks and the local reading cannot move. A sea
 * day keeps the ship's clock and has no zone by design (listed, never asked); an unresolved port
 * is asked per entry. A clock the port skipped is reported; a repeated hour takes the earlier
 * occurrence and is logged. The legacy columns and the stop's day are never written.
 */

const SELECT = {
  id: true,
  cruiseId: true,
  portId: true,
  date: true,
  isAtSea: true,
  arrivalTime: true,
  departureTime: true,
  arrivalUtc: true,
  departureUtc: true,
  stopZone: true,
  stopDate: true,
  timePrecision: true,
  unresolvedPortName: true,
  updatedAt: true,
  port: { select: { timezone: true, lat: true, lon: true } },
  cruise: { select: { userId: true } },
} as const;

type Row = {
  id: string;
  cruiseId: string;
  portId: number | null;
  date: Date | null;
  isAtSea: boolean;
  arrivalTime: Date | null;
  departureTime: Date | null;
  arrivalUtc: Date | null;
  departureUtc: Date | null;
  stopZone: string | null;
  stopDate: Date | null;
  timePrecision: string | null;
  unresolvedPortName: string | null;
  updatedAt: Date;
  port: { timezone: string | null; lat: number; lon: number } | null;
  cruise: { userId: string };
};

const TOUCHED = ["stopZone", "arrivalUtc", "departureUtc", "timePrecision"] as const;

function snapshotOf(r: Row): Columns {
  return {
    portId: r.portId,
    date: col(r.date),
    isAtSea: r.isAtSea,
    arrivalTime: col(r.arrivalTime),
    departureTime: col(r.departureTime),
    arrivalUtc: col(r.arrivalUtc),
    departureUtc: col(r.departureUtc),
    stopZone: r.stopZone,
    stopDate: col(r.stopDate),
    timePrecision: r.timePrecision,
    unresolvedPortName: r.unresolvedPortName,
    // What the zone was derived from: a corrected port invalidates the reviewed proposal.
    portZone: r.port?.timezone ?? null,
    portLat: r.port?.lat ?? null,
    portLon: r.port?.lon ?? null,
    updatedAt: col(r.updatedAt),
  };
}

function candidateOf(r: Row, opts: JudgeOpts = {}): Candidate {
  const base: Base = {
    domain: "cruise_stops",
    rowId: r.id,
    part: "row",
    userId: r.cruise.userId,
    snapshot: snapshotOf(r),
    before: {
      stopZone: r.stopZone,
      arrivalUtc: col(r.arrivalUtc),
      departureUtc: col(r.departureUtc),
      timePrecision: r.timePrecision,
    },
    days: utcDays([r.arrivalTime, r.departureTime, r.stopDate ?? r.date]),
    link: `/cruises/${r.cruiseId}`,
  };
  const hasTime = Boolean(r.arrivalTime || r.departureTime);
  const classification = hasTime ? ("wall_clock" as const) : ("date_only" as const);
  if (r.isAtSea) return reported(base, classification, "sea_day", null);
  if (!r.port) return noPlace(base);
  const wall = wallOf(r.arrivalTime ?? r.departureTime);
  const probe =
    forcedProbe(opts) ??
    probeZone({ catalogueZone: r.port.timezone, lat: r.port.lat, lon: r.port.lon });
  if (probe.kind === "none") return noPlace(base);
  if (probe.kind === "conflict") return borderConflict(base, classification, probe, wall);
  const zone = probe.zone;
  const arrival = readWall(r.arrivalTime, r.arrivalUtc, zone, opts.gap);
  const departure = readWall(r.departureTime, r.departureUtc, zone, opts.gap);
  const failure =
    firstFailure([arrival, departure]) ??
    (arrival.ok && departure.ok && gapInvertsSpan(opts.gap, arrival.utc, departure.utc)
      ? "dst_gap"
      : null);
  if (failure || !arrival.ok || !departure.ok) {
    const cls = failure === "classification_conflict" ? "unknown" : classification;
    return reported(base, cls, failure ?? "classification_conflict", zone, {
      before: wall,
      after: null,
    });
  }
  const precision = hasTime ? "minute" : (r.timePrecision ?? (r.stopDate ? "day" : null));
  return {
    ...base,
    classification,
    action: "write",
    exception: arrival.ambiguous || departure.ambiguous ? "repeated_hour" : null,
    zone,
    zoneSource: probe.source,
    candidates: [],
    proposal: {
      stopZone: zone,
      arrivalUtc: col(arrival.utc),
      departureUtc: col(departure.utc),
      timePrecision: precision,
    },
    sample: { before: wall, after: localMinute(arrival.utc ?? departure.utc, zone) },
  };
}

export async function cruiseStopCandidates(userId: string): Promise<Candidate[]> {
  const rows: Row[] = await prisma.cruiseStop.findMany({
    where: { stopZone: null, cruise: { userId } },
    select: SELECT,
    orderBy: { id: "asc" },
  });
  const out = await Promise.all(rows.map((r) => withOptions((o) => candidateOf(r, o))));
  return out.filter((c): c is Candidate => c !== null);
}

const toData = (values: Columns) =>
  Object.fromEntries(
    TOUCHED.map((k) => {
      const v = values[k];
      if (k === "arrivalUtc" || k === "departureUtc") {
        return [k, typeof v === "string" ? new Date(v) : null];
      }
      return [k, v];
    })
  );

export const cruiseStopWriter: DomainWriter = {
  marksDaysItself: false,
  async snapshot(tx: DbTransaction, rowId: string) {
    const r = await tx.cruiseStop.findUnique({ where: { id: rowId }, select: SELECT });
    return r ? snapshotOf(r) : null;
  },
  async apply(tx: DbTransaction, rowId: string, _part: string, values: Columns) {
    // share-exempt: each account confirms its own copies; no write into another account
    const r = await tx.cruiseStop.updateMany({
      where: { id: rowId, stopZone: null },
      data: toData(values),
    });
    return r.count;
  },
  async restore(tx: DbTransaction, rowId: string, _part: string, before: Columns, zone: string) {
    // share-exempt: zone completion undo, the account's own rows only
    const r = await tx.cruiseStop.updateMany({
      where: { id: rowId, stopZone: zone },
      data: toData(before),
    });
    return r.count;
  },
};
