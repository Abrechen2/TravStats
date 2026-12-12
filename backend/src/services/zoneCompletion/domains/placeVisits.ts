import { prisma, type DbTransaction } from "../../../db";
import { col, localMinute, probeZone, utcDays } from "../resolve";
import { forcedProbe, withOptions } from "../options";
import type { Candidate, Columns, DomainWriter, JudgeOpts } from "../types";
import { borderConflict, noPlace, reported, wallOf, type Base } from "./judge";

/**
 * Place visits. Only a visit with a real instant (`visitedAtUtc`) gets a zone: the zone names the
 * place's clock and the instant stays as stored. A visit without one keeps precision `unknown`
 * (ADR 0002 Q4) and is listed, never written — the mixed legacy `visitedAt` alone proves nothing.
 *
 * The instant is proven only when the legacy column agrees with it: the web meaning (the place's
 * wall clock as fake UTC) must read the same minute through the new zone, or — for a row the
 * Companion wrote — the legacy column must hold the instant itself. Anything else contradicts
 * itself and is reported as a classification conflict.
 */

const SELECT = {
  id: true,
  userId: true,
  placeId: true,
  visitedAt: true,
  visitedAtUtc: true,
  visitedZone: true,
  visitedPrecision: true,
  writtenVia: true,
  updatedAt: true,
  place: { select: { lat: true, lon: true } },
} as const;

type Row = {
  id: string;
  userId: string;
  placeId: string;
  visitedAt: Date | null;
  visitedAtUtc: Date | null;
  visitedZone: string | null;
  visitedPrecision: string | null;
  writtenVia: string | null;
  updatedAt: Date;
  place: { lat: number; lon: number };
};

function snapshotOf(r: Row): Columns {
  return {
    visitedAt: col(r.visitedAt),
    visitedAtUtc: col(r.visitedAtUtc),
    visitedZone: r.visitedZone,
    visitedPrecision: r.visitedPrecision,
    writtenVia: r.writtenVia,
    placeLat: r.place.lat,
    placeLon: r.place.lon,
    updatedAt: col(r.updatedAt),
  };
}

/** Whether the legacy column agrees with the instant read on `zone`. */
export function legacyAgrees(r: Row, utc: Date, zone: string): boolean {
  if (!r.visitedAt) return true;
  const webMeaning = wallOf(r.visitedAt) === localMinute(utc, zone);
  const companionMeaning = r.visitedAt.getTime() === utc.getTime();
  if (r.writtenVia === "companion") return companionMeaning;
  if (r.writtenVia === "web") return webMeaning;
  return webMeaning || companionMeaning;
}

function candidateOf(r: Row, opts: JudgeOpts = {}): Candidate {
  const base: Base = {
    domain: "place_visits",
    rowId: r.id,
    part: "row",
    userId: r.userId,
    snapshot: snapshotOf(r),
    before: { visitedZone: r.visitedZone },
    days: utcDays([r.visitedAtUtc ?? r.visitedAt]),
    link: `/places/${r.placeId}`,
  };
  const utc = r.visitedAtUtc;
  if (!utc) {
    const cls = r.visitedAt ? ("unknown" as const) : ("no_time" as const);
    return reported(base, cls, "no_instant", null);
  }
  const probe = forcedProbe(opts) ?? probeZone(r.place, [utc]);
  if (probe.kind === "none") return noPlace(base);
  const shown = localMinute(utc, null);
  if (probe.kind === "conflict") return borderConflict(base, "real_instant", probe, shown);
  const zone = probe.zone;
  const sample = { before: wallOf(r.visitedAt) ?? shown, after: localMinute(utc, zone) };
  if (!legacyAgrees(r, utc, zone)) {
    return reported(base, "unknown", "classification_conflict", zone, sample, probe.source);
  }
  return {
    ...base,
    classification: "real_instant",
    action: "write",
    exception: null,
    zone,
    zoneSource: probe.source,
    candidates: [],
    proposal: { visitedZone: zone },
    sample,
  };
}

export async function placeVisitCandidates(userId: string): Promise<Candidate[]> {
  const rows: Row[] = await prisma.placeVisit.findMany({
    where: { userId, visitedZone: null },
    select: SELECT,
    orderBy: { id: "asc" },
  });
  const out = await Promise.all(rows.map((r) => withOptions((o) => candidateOf(r, o))));
  return out.filter((c): c is Candidate => c !== null);
}

export const placeVisitWriter: DomainWriter = {
  marksDaysItself: false,
  async snapshot(tx: DbTransaction, rowId: string) {
    const r = await tx.placeVisit.findUnique({ where: { id: rowId }, select: SELECT });
    return r ? snapshotOf(r) : null;
  },
  async apply(tx: DbTransaction, rowId: string, _part: string, values: Columns) {
    // share-exempt: each account confirms its own copies; no write into another account
    const r = await tx.placeVisit.updateMany({
      where: { id: rowId, visitedZone: null },
      data: { visitedZone: values.visitedZone as string },
    });
    return r.count;
  },
  async restore(tx: DbTransaction, rowId: string, _part: string, before: Columns, zone: string) {
    // share-exempt: zone completion undo, the account's own rows only
    const r = await tx.placeVisit.updateMany({
      where: { id: rowId, visitedZone: zone },
      data: { visitedZone: before.visitedZone as string | null },
    });
    return r.count;
  },
};
