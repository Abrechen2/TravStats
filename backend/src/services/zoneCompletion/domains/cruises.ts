import { prisma, type DbTransaction } from "../../../db";
import { col, probeZone, utcDays } from "../resolve";
import { forcedProbe, withOptions } from "../options";
import type { Candidate, Columns, DomainWriter, JudgeOpts } from "../types";
import { borderConflict, noPlace, reported, type Base } from "./judge";

/**
 * Cruises. A cruise carries DAYS (`startDay`/`endDay`, `@db.Date`) and the zone of each end's
 * port, so it is `date_only`: the zone names the port's clock and moves no day. An end gets a zone
 * only while its day column is set; an end that still lives in the legacy `startDate`/`endDate`
 * anchor alone would be re-read through the zone, so it is reported, never written. Each end is
 * its own candidate (`start` / `end`); the day columns are never written.
 */

const PORT = { select: { timezone: true, lat: true, lon: true } } as const;
const SELECT = {
  id: true,
  userId: true,
  departurePortId: true,
  arrivalPortId: true,
  startDate: true,
  endDate: true,
  startDay: true,
  endDay: true,
  startZone: true,
  endZone: true,
  updatedAt: true,
  departurePort: PORT,
  arrivalPort: PORT,
} as const;

type Port = { timezone: string | null; lat: number; lon: number } | null;
type Row = {
  id: string;
  userId: string;
  departurePortId: number | null;
  arrivalPortId: number | null;
  startDate: Date | null;
  endDate: Date | null;
  startDay: Date | null;
  endDay: Date | null;
  startZone: string | null;
  endZone: string | null;
  updatedAt: Date;
  departurePort: Port;
  arrivalPort: Port;
};

type End = "start" | "end";
const ZONE_FIELD = { start: "startZone", end: "endZone" } as const;

function snapshotOf(r: Row): Columns {
  return {
    departurePortId: r.departurePortId,
    arrivalPortId: r.arrivalPortId,
    startDate: col(r.startDate),
    endDate: col(r.endDate),
    startDay: col(r.startDay),
    endDay: col(r.endDay),
    startZone: r.startZone,
    endZone: r.endZone,
    // What the zones were derived from: a corrected port invalidates the reviewed proposal.
    depPort: r.departurePort
      ? [r.departurePort.timezone, r.departurePort.lat, r.departurePort.lon].join("|")
      : null,
    arrPort: r.arrivalPort
      ? [r.arrivalPort.timezone, r.arrivalPort.lat, r.arrivalPort.lon].join("|")
      : null,
    updatedAt: col(r.updatedAt),
  };
}

function endCandidate(r: Row, end: End, opts: JudgeOpts = {}): Candidate | null {
  const field = ZONE_FIELD[end];
  if (r[field]) return null;
  const day = end === "start" ? r.startDay : r.endDay;
  const anchor = end === "start" ? r.startDate : r.endDate;
  const port = end === "start" ? r.departurePort : r.arrivalPort;
  const dayText = day ? day.toISOString().slice(0, 10) : null;
  const base: Base = {
    domain: "cruises",
    rowId: r.id,
    part: end,
    userId: r.userId,
    snapshot: snapshotOf(r),
    before: { [field]: null },
    days: utcDays([day ?? anchor]),
    link: `/cruises/${r.id}`,
  };
  const classification = day
    ? ("date_only" as const)
    : anchor
      ? ("unknown" as const)
      : ("no_time" as const);
  if (!port) return noPlace(base);
  const probe =
    forcedProbe(opts) ?? probeZone({ catalogueZone: port.timezone, lat: port.lat, lon: port.lon });
  if (probe.kind === "none") return noPlace(base);
  if (probe.kind === "conflict") return borderConflict(base, classification, probe, dayText);
  if (!day && anchor) {
    return reported(base, "unknown", "day_anchor_ambiguous", probe.zone, null, probe.source);
  }
  return {
    ...base,
    classification,
    action: "write",
    exception: null,
    zone: probe.zone,
    zoneSource: probe.source,
    candidates: [],
    proposal: { [field]: probe.zone },
    sample: { before: dayText, after: dayText },
  };
}

export async function cruiseCandidates(userId: string): Promise<Candidate[]> {
  const rows: Row[] = await prisma.cruise.findMany({
    where: { userId, OR: [{ startZone: null }, { endZone: null }] },
    select: SELECT,
    orderBy: { id: "asc" },
  });
  const out = await Promise.all(
    rows.flatMap((r) =>
      (["start", "end"] as const).map((end) => withOptions((o) => endCandidate(r, end, o)))
    )
  );
  return out.filter((c): c is Candidate => c !== null);
}

export const cruiseWriter: DomainWriter = {
  marksDaysItself: false,
  async snapshot(tx: DbTransaction, rowId: string) {
    const r = await tx.cruise.findUnique({ where: { id: rowId }, select: SELECT });
    return r ? snapshotOf(r) : null;
  },
  async apply(tx: DbTransaction, rowId: string, part: string, values: Columns) {
    const field = ZONE_FIELD[part as End];
    // share-exempt: each account confirms its own copies; no write into another account
    const r = await tx.cruise.updateMany({
      where: { id: rowId, [field]: null },
      data: { [field]: values[field] },
    });
    return r.count;
  },
  async restore(tx: DbTransaction, rowId: string, part: string, before: Columns, zone: string) {
    const field = ZONE_FIELD[part as End];
    // share-exempt: zone completion undo, the account's own rows only
    const r = await tx.cruise.updateMany({
      where: { id: rowId, [field]: zone },
      data: { [field]: before[field] },
    });
    return r.count;
  },
};
