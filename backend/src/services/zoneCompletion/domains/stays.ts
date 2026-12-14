import { prisma, type DbTransaction } from "../../../db";
import { wallToInstant, type GapChoice } from "../gap";
import { forcedProbe, withOptions } from "../options";
import { col, localMinute, probeZone, utcDays } from "../resolve";
import { gapInvertsSpan } from "./judge";
import type {
  Candidate,
  Columns,
  DomainWriter,
  JudgeOpts,
  ZoneCompletionException,
} from "../types";

/**
 * Lodging stays. The truth a person typed is the hotel's DAY plus an optional "HH:mm" on the
 * hotel's clock; without a zone the instants (`check_in_at`/`check_out_at`) stayed null (zone
 * audit gap 7). With the hotel's zone (its coordinates) they are rebuilt from exactly those wall
 * clocks — the same rule as `stayColumns` — so the local reading cannot move. A check-in time the
 * hotel's clock skipped is reported, never placed; a repeated hour takes the earlier occurrence
 * and is logged. The day columns are never written.
 */

const SELECT = {
  id: true,
  userId: true,
  lodgingId: true,
  checkIn: true,
  checkOut: true,
  checkInTime: true,
  checkOutTime: true,
  checkInDate: true,
  checkOutDate: true,
  checkInAt: true,
  checkOutAt: true,
  stayZone: true,
  lodging: { select: { lat: true, lon: true } },
  updatedAt: true,
} as const;

type Row = {
  id: string;
  userId: string;
  lodgingId: string;
  checkIn: Date | null;
  checkOut: Date | null;
  checkInTime: string | null;
  checkOutTime: string | null;
  checkInDate: Date | null;
  checkOutDate: Date | null;
  checkInAt: Date | null;
  checkOutAt: Date | null;
  stayZone: string | null;
  lodging: { lat: number | null; lon: number | null };
  updatedAt: Date;
};

const TOUCHED = ["stayZone", "checkInAt", "checkOutAt"] as const;

function snapshotOf(r: Row): Columns {
  return {
    checkIn: col(r.checkIn),
    checkOut: col(r.checkOut),
    checkInTime: r.checkInTime,
    checkOutTime: r.checkOutTime,
    checkInDate: col(r.checkInDate),
    checkOutDate: col(r.checkOutDate),
    checkInAt: col(r.checkInAt),
    checkOutAt: col(r.checkOutAt),
    stayZone: r.stayZone,
    lodgingLat: r.lodging.lat,
    lodgingLon: r.lodging.lon,
    updatedAt: col(r.updatedAt),
  };
}

/** The hotel-local day of one end: the DATE column, else the legacy UTC-midnight day. */
const dayOf = (date: Date | null, legacy: Date | null): string | null =>
  (date ?? legacy)?.toISOString().slice(0, 10) ?? null;

type EndReading =
  | { ok: true; utc: Date | null; ambiguous: boolean; wall: string | null }
  | { ok: false; exception: ZoneCompletionException; wall: string | null };

function readEnd(
  day: string | null,
  time: string | null,
  stored: Date | null,
  legacy: Date | null,
  date: Date | null,
  zone: string,
  gap?: GapChoice
): EndReading {
  const wall = day && time ? `${day}T${time}` : null;
  // The two day columns disagree: nothing says which one the person meant.
  if (date && legacy && date.toISOString().slice(0, 10) !== legacy.toISOString().slice(0, 10)) {
    return { ok: false, exception: "classification_conflict", wall };
  }
  if (!wall) return { ok: true, utc: stored, ambiguous: false, wall };
  const r = wallToInstant(wall, zone, gap);
  if (!r) return { ok: false, exception: "dst_gap", wall };
  if (stored && stored.getTime() !== r.utc.getTime()) {
    return { ok: false, exception: "classification_conflict", wall };
  }
  return { ok: true, utc: r.utc, ambiguous: r.ambiguous, wall };
}

function candidateOf(r: Row, opts: JudgeOpts = {}): Candidate {
  const before: Columns = {
    stayZone: r.stayZone,
    checkInAt: col(r.checkInAt),
    checkOutAt: col(r.checkOutAt),
  };
  const inDay = dayOf(r.checkInDate, r.checkIn);
  const outDay = dayOf(r.checkOutDate, r.checkOut);
  const hasTime = Boolean(r.checkInTime || r.checkOutTime);
  const base = {
    domain: "lodging_stays" as const,
    rowId: r.id,
    part: "row",
    userId: r.userId,
    snapshot: snapshotOf(r),
    before,
    days: utcDays([inDay, outDay]),
    link: `/lodging/${r.lodgingId}`,
    candidates: [] as string[],
  };
  const classification = hasTime ? ("wall_clock" as const) : ("date_only" as const);
  const wallIn = inDay && r.checkInTime ? `${inDay}T${r.checkInTime}` : null;
  const probe = forcedProbe(opts) ?? probeZone(r.lodging, []);
  if (probe.kind === "none") {
    return {
      ...base,
      classification: "no_place",
      action: "report",
      exception: "no_place",
      zone: null,
      zoneSource: null,
      proposal: null,
      sample: null,
    };
  }
  if (probe.kind === "conflict") {
    return {
      ...base,
      classification,
      action: "ask",
      exception: "border_conflict",
      zone: null,
      zoneSource: null,
      candidates: probe.candidates,
      proposal: null,
      sample: { before: wallIn, after: null },
    };
  }
  const zone = probe.zone;
  const inRead = readEnd(
    inDay,
    r.checkInTime,
    r.checkInAt,
    r.checkIn,
    r.checkInDate,
    zone,
    opts.gap
  );
  const outRead = readEnd(
    outDay,
    r.checkOutTime,
    r.checkOutAt,
    r.checkOut,
    r.checkOutDate,
    zone,
    opts.gap
  );
  const inverted = inRead.ok && outRead.ok && gapInvertsSpan(opts.gap, inRead.utc, outRead.utc);
  const ends: EndReading[] = [
    inRead,
    inverted ? { ok: false, exception: "dst_gap", wall: outRead.wall } : outRead,
  ];
  const failed = ends.find((e) => !e.ok);
  if (failed && !failed.ok) {
    return {
      ...base,
      classification: failed.exception === "classification_conflict" ? "unknown" : classification,
      action: "report",
      exception: failed.exception,
      zone,
      zoneSource: probe.source,
      proposal: null,
      sample: { before: failed.wall, after: null },
    };
  }
  const [inEnd, outEnd] = ends as Array<Extract<EndReading, { ok: true }>>;
  return {
    ...base,
    classification,
    action: "write",
    exception: inEnd.ambiguous || outEnd.ambiguous ? "repeated_hour" : null,
    zone,
    zoneSource: probe.source,
    proposal: { stayZone: zone, checkInAt: col(inEnd.utc), checkOutAt: col(outEnd.utc) },
    sample: { before: wallIn ?? inDay, after: localMinute(inEnd.utc, zone) ?? inDay },
  };
}

export async function stayCandidates(userId: string): Promise<Candidate[]> {
  const rows: Row[] = await prisma.lodgingStay.findMany({
    where: { userId, stayZone: null },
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
      return [k, k === "stayZone" ? v : typeof v === "string" ? new Date(v) : null];
    })
  );

export const stayWriter: DomainWriter = {
  marksDaysItself: false,
  async snapshot(tx: DbTransaction, rowId: string) {
    const r = await tx.lodgingStay.findUnique({ where: { id: rowId }, select: SELECT });
    return r ? snapshotOf(r) : null;
  },
  apply(tx: DbTransaction, rowId: string, _part: string, values: Columns) {
    // share-exempt: zone completion runs per account; each copy's owner confirms their own rows
    return tx.lodgingStay
      .updateMany({ where: { id: rowId, stayZone: null }, data: toData(values) })
      .then((r) => r.count);
  },
  restore(tx: DbTransaction, rowId: string, _part: string, before: Columns, zone: string) {
    // share-exempt: zone completion undo, the account's own rows only
    return tx.lodgingStay
      .updateMany({ where: { id: rowId, stayZone: zone }, data: toData(before) })
      .then((r) => r.count);
  },
};
