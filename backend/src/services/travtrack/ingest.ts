import { randomUUID } from "node:crypto";

import { prisma, type DbTransaction } from "../../db";
import { Prisma } from "../../prisma";
import { AppError } from "../../middleware/errorHandler";
import logger from "../../utils/logger";

import {
  inDeletedRange,
  inPrivacyZone,
  judgePoint,
  payloadHash,
  positionKey,
  type DropReason,
  type EntryRef,
  type ParsedPoint,
} from "./classify";
import { deletedPointDigest, deletedPointDigests } from "./deletedPoints";
import { clipSpan, parseGaps, type ParsedGap, type RejectedGap } from "./gaps";
import { addLinks, entryKey, resolveEntries } from "./links";
import { scheduleVisitRunAfterUpload } from "./visits/backgroundRuns";
import { scheduleTimeAtPlacesRun } from "../timeAtPlaces/backgroundRuns";
import { markTravTrackDaysDirty, neighbourDaysOf, utcDaysOf, zoneEvidenceDays } from "./dirtyDays";
import { takeTravTrackLock } from "./lock";

/**
 * Storing one upload of TravTrack positions (TravTrack plan T2; ported from
 * the archived location history, spec 2026-10-20 §10.2) — synchronously,
 * idempotently, in one transaction, and with an outcome for every point:
 * nothing is dropped silently, and only a non-2xx answer means "send again".
 *
 * Per point the order is zone → deleted range → deleted point → duplicate
 * (a point deleted by itself, `deletedPoints.ts`, answers `deleted_range` like
 * a deleted span: the same final "this was deleted" to every client, and no
 * new reason a phone in the field would not know). A fix inside a
 * privacy zone — one in force, or a former zone's circle from before it went
 * (`zones.ts`) — is never stored and never even compared, whatever else holds.
 *
 * A duplicate still gets the links it is missing — the trip recorder and the
 * flight recorder hand over the same fix in two uploads — and an upload never
 * removes a link. An entry this account does not own is counted `unlinked`
 * and logged; the point itself is stored.
 *
 * Every source goes through here (plan E8): the Companion (`companion:<deviceId>`,
 * with its uploadId as the receipt), a GPX file (`gpx:<importId>`, no receipt),
 * and later OwnTracks/Overland. The origin and its own id (`originRef`) make a
 * repeat from the same source a duplicate; the position key makes one from
 * any other source a duplicate too.
 */

export type PointOutcome =
  | {
      index: number;
      id: string | null;
      outcome: "stored" | "duplicate";
      /** The point's `zone` was not a name this server knows: stored without it (ADR 0004). */
      zoneDropped?: true;
    }
  | { index: number; id: string | null; outcome: "dropped"; reason: DropReason };

export type IngestResult = {
  /** The client's receipt id; null for a source without one (a file import). */
  uploadId: string | null;
  stored: number;
  duplicate: number;
  dropped: number;
  /** Links this upload added (to new and to already stored points). */
  linked: number;
  /** Entry names this account does not own: counted, never stored. */
  unlinked: number;
  /** Gap pieces stored after clipping against deleted spans. */
  gapsStored: number;
  /**
   * Gaps that could not be read (index in the request + code), final for the
   * client like a dropped point. Absent on a receipt stored before this field.
   */
  gapsRejected: RejectedGap[];
  outcomes: PointOutcome[];
};

/** How long a receipt answers a retry. */
export const RECEIPT_DAYS = 30;

type Tx = DbTransaction;

/** The stored answer for this uploadId, or null; another content under the id is refused. */
async function receiptFor(tx: Tx, userId: string, uploadId: string, hash: string) {
  const receipt = await tx.travTrackUpload.findUnique({
    where: { userId_uploadId: { userId, uploadId } },
    select: { payloadHash: true, result: true },
  });
  if (!receipt) return null;
  if (receipt.payloadHash !== hash) {
    throw new AppError(
      "This uploadId was already used with other points",
      409,
      "RECORDING_UPLOAD_ID_REUSED"
    );
  }
  const stored = receipt.result as unknown as IngestResult;
  return { ...stored, gapsRejected: stored.gapsRejected ?? [] };
}

/** The stored points this upload names again — by the origin's id or by position — and their ids. */
async function alreadyHeld(tx: Tx, userId: string, origin: string, points: readonly ParsedPoint[]) {
  if (points.length === 0)
    return { byRef: new Map<string, string>(), byKey: new Map<string, string>() };
  // Only the batch's own seconds: never the whole span between its first and
  // last point, which two far-apart points would stretch over years.
  const seconds = [...new Set(points.map((p) => p.tS))];
  const [byRef, byPosition] = await Promise.all([
    tx.travTrackPoint.findMany({
      where: { userId, origin, originRef: { in: points.map((p) => p.ref) } },
      select: { id: true, originRef: true },
    }),
    tx.travTrackPoint.findMany({
      where: { userId, tS: { in: seconds } },
      select: { id: true, tS: true, lat: true, lon: true },
    }),
  ]);
  return {
    byRef: new Map(byRef.map((r) => [r.originRef, r.id])),
    byKey: new Map(byPosition.map((r) => [positionKey(r), r.id])),
  };
}

/**
 * The circles of zones that are gone (removed, moved, shrunk) still covering a
 * fix of this batch: those whose exclusion ends after its earliest point.
 */
async function tombstonesFor(tx: Tx, userId: string, points: readonly ParsedPoint[]) {
  if (points.length === 0) return [];
  return tx.travTrackZoneTombstone.findMany({
    where: { userId, untilAt: { gt: new Date(Math.min(...points.map((p) => p.tMs))) } },
    select: { lat: true, lon: true, radiusM: true, untilAt: true },
  });
}

type Tombstone = { lat: number; lon: number; radiusM: number; untilAt: Date };

/** Inside a zone in force, or inside a former zone's circle from before it went. */
const protectedFix = (
  p: ParsedPoint,
  zones: readonly { lat: number; lon: number; radiusM: number }[],
  tombstones: readonly Tombstone[]
): boolean =>
  inPrivacyZone(p, zones) ||
  inPrivacyZone(
    p,
    tombstones.filter((t) => p.tMs < t.untilAt.getTime())
  );

/** The deleted spans that can touch this upload: those overlapping its points' and gaps' extent. */
async function rangesFor(
  tx: Tx,
  userId: string,
  points: readonly ParsedPoint[],
  gaps: readonly ParsedGap[]
) {
  const starts = [...points.map((p) => p.tMs), ...gaps.map((g) => g.fromMs)];
  const ends = [...points.map((p) => p.tMs + 1), ...gaps.map((g) => g.toMs)];
  if (starts.length === 0) return [];
  return tx.travTrackDeletedRange.findMany({
    where: {
      userId,
      fromAt: { lt: new Date(Math.max(...ends)) },
      toAt: { gt: new Date(Math.min(...starts)) },
    },
    select: { fromAt: true, toAt: true },
  });
}

type Judgement = {
  outcomes: PointOutcome[];
  fresh: Array<ParsedPoint & { pointId: string }>;
  /** Which stored (or newly stored) point each candidate's entries attach to. */
  attach: Array<{ pointId: string; entries: EntryRef[] }>;
};

function judgeAll(
  candidates: readonly ParsedPoint[],
  zones: readonly { lat: number; lon: number; radiusM: number }[],
  tombstones: readonly Tombstone[],
  ranges: readonly { fromAt: Date; toAt: Date }[],
  held: { byRef: Map<string, string>; byKey: Map<string, string> },
  deleted: { userId: string; digests: ReadonlySet<string> }
): Judgement {
  const out: Judgement = { outcomes: [], fresh: [], attach: [] };
  for (const p of candidates) {
    const key = positionKey(p);
    // The same outcome for a zone in force and a former one: the answer must
    // not tell which circles once existed.
    if (protectedFix(p, zones, tombstones)) {
      out.outcomes.push({ index: p.index, id: p.ref, outcome: "dropped", reason: "privacy_zone" });
      continue;
    }
    if (
      inDeletedRange(p.tMs, ranges) ||
      (deleted.digests.size > 0 && deleted.digests.has(deletedPointDigest(deleted.userId, p)))
    ) {
      out.outcomes.push({ index: p.index, id: p.ref, outcome: "dropped", reason: "deleted_range" });
      continue;
    }
    const existing = held.byRef.get(p.ref) ?? held.byKey.get(key);
    if (existing) {
      out.outcomes.push({ index: p.index, id: p.ref, outcome: "duplicate" });
      out.attach.push({ pointId: existing, entries: p.entries });
      continue;
    }
    // Twice in this very batch: the first is stored, the second is its duplicate.
    const pointId = randomUUID();
    held.byRef.set(p.ref, pointId);
    held.byKey.set(key, pointId);
    out.fresh.push({ ...p, pointId });
    out.attach.push({ pointId, entries: p.entries });
    out.outcomes.push({
      index: p.index,
      id: p.ref,
      outcome: "stored",
      ...(p.zoneDropped !== null ? { zoneDropped: true as const } : {}),
    });
  }
  return out;
}

/** The fresh points the INSERT skipped become duplicates, and no link names their unstored id. */
function reconcileSkipped(judged: Judgement, inserted: readonly { id: string }[]): void {
  const kept = new Set(inserted.map((r) => r.id));
  const skipped = new Map(
    judged.fresh.filter((p) => !kept.has(p.pointId)).map((p) => [p.index, p.pointId])
  );
  const skippedIds = new Set(skipped.values());
  judged.fresh = judged.fresh.filter((p) => kept.has(p.pointId));
  judged.attach = judged.attach.filter((a) => !skippedIds.has(a.pointId));
  judged.outcomes = judged.outcomes.map((o) =>
    o.outcome === "stored" && skipped.has(o.index) ? { ...o, outcome: "duplicate" as const } : o
  );
}

/** Resolves every named entry and adds the links; returns how many were added and refused. */
async function linkAll(tx: Tx, userId: string, attach: Judgement["attach"]) {
  const named = attach.flatMap((a) => a.entries);
  if (named.length === 0) return { linked: 0, unlinked: 0 };
  const resolved = await resolveEntries(tx, userId, named);
  let unlinked = 0;
  const pairs = attach.flatMap((a) =>
    a.entries.flatMap((e) => {
      const to = resolved.get(entryKey(e));
      if (!to) {
        unlinked += 1;
        return [];
      }
      return [{ pointId: a.pointId, kind: to.kind, id: to.id }];
    })
  );
  return { linked: await addLinks(tx, userId, pairs), unlinked };
}

async function storeGaps(
  tx: Tx,
  userId: string,
  deviceId: string,
  gaps: readonly ParsedGap[],
  ranges: readonly { fromAt: Date; toAt: Date }[]
): Promise<number> {
  const pieces = gaps.flatMap((g) =>
    clipSpan(g, ranges).map((s) => ({
      userId,
      deviceId,
      reason: g.reason,
      fromAt: new Date(s.fromMs),
      toAt: new Date(s.toMs),
    }))
  );
  if (pieces.length === 0) return 0;
  const { count } = await tx.travTrackGap.createMany({ data: pieces, skipDuplicates: true });
  return count;
}

/**
 * One warning per batch for the stored points whose zone name this server does
 * not know: how many, which names, and the tzdata/ICU this server reads them
 * with — so a name from a newer phone is visible instead of silently null.
 */
function logDroppedZones(
  fresh: readonly ParsedPoint[],
  origin: string,
  uploadId: string | null
): void {
  const names = fresh.flatMap((p) => (p.zoneDropped !== null ? [p.zoneDropped] : []));
  if (names.length === 0) return;
  logger.warn({
    operation: "travtrack.points.zoneDropped",
    message: "Points stored without their zone: the name is not known to this server's tzdata",
    origin,
    uploadId,
    count: names.length,
    names: [...new Set(names)].slice(0, 5),
    tzdata: process.versions.tz ?? null,
    icu: process.versions.icu ?? null,
  });
}

/** The work of one upload inside its transaction (`ingestPoints`). */
async function ingestIn(
  tx: Tx,
  input: IngestInput,
  gaps: readonly ParsedGap[],
  gapsRejected: readonly RejectedGap[],
  hash: string | null
): Promise<{ result: IngestResult; replayed: boolean }> {
  const { userId, origin, deviceId, uploadId } = input;
  if (input.lockTimeoutMs !== undefined) {
    // A bounded wait for the account's lock: a batch behind a long derivation
    // gives up and is retried later instead of holding its transaction open.
    const ms = Math.max(1, Math.floor(input.lockTimeoutMs));
    await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '${ms}ms'`);
    await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '${ms * 2}ms'`);
  }
  await takeTravTrackLock(tx, userId);
  // The caller's own condition, under the lock: an import that was deleted
  // meanwhile throws here and this batch stores nothing.
  if (input.fence) await input.fence(tx);
  if (uploadId !== null && hash !== null) {
    const stored = await receiptFor(tx, userId, uploadId, hash);
    if (stored) return { result: stored, replayed: true };
  }

  const dropped: PointOutcome[] = [];
  const candidates: ParsedPoint[] = [];
  for (const [index, raw] of input.points.entries()) {
    const judged = judgePoint(raw, index);
    if (judged.kind === "dropped") {
      dropped.push({ index, id: judged.ref, outcome: "dropped", reason: judged.reason });
    } else {
      candidates.push(judged.point);
    }
  }

  const [ranges, held, zones, tombstones, deletedDigests] = await Promise.all([
    rangesFor(tx, userId, candidates, gaps),
    alreadyHeld(tx, userId, origin, candidates),
    tx.travTrackPrivacyZone.findMany({
      where: { userId },
      select: { lat: true, lon: true, radiusM: true },
    }),
    tombstonesFor(tx, userId, candidates),
    deletedPointDigests(tx, userId, candidates),
  ]);
  const judged = judgeAll(candidates, zones, tombstones, ranges, held, {
    userId,
    digests: deletedDigests,
  });

  if (judged.fresh.length > 0) {
    // One multi-row INSERT … ON CONFLICT DO NOTHING: a row the judgement did
    // not see (another writer's, a constraint it cannot read) is a duplicate,
    // never an aborted batch.
    const inserted = await tx.travTrackPoint.createManyAndReturn({
      skipDuplicates: true,
      select: { id: true },
      data: judged.fresh.map((p) => ({
        id: p.pointId,
        userId,
        t: new Date(p.tMs),
        tS: p.tS,
        lat: p.lat,
        lon: p.lon,
        accuracyM: p.accuracyM,
        altitudeM: p.altitudeM,
        speedMps: p.speedMps,
        course: p.course,
        motion: p.motion,
        origin,
        originRef: p.ref,
        deviceId,
        zone: p.zone,
        purpose: p.purpose,
      })),
    });
    if (inserted.length < judged.fresh.length) reconcileSkipped(judged, inserted);
  }
  // The projections (country days, E6) re-derive the days that gained a
  // point, and the neighbours that read it as context — in this transaction,
  // so a day is never stored and unmarked. Every source: the Companion, a
  // file import's batches, later OwnTracks/Overland.
  if (judged.fresh.length > 0) {
    const fresh = judged.fresh.map((p) => ({ tMs: p.tMs, deviceId }));
    // D-1 .. D+8: a fix moves a travel-local day edge and its zone governs up to a week on
    // (ADR 0004); late uploads re-derive the days they reach, nothing is frozen.
    await markTravTrackDaysDirty(tx, userId, [
      ...zoneEvidenceDays(utcDaysOf(fresh.map((p) => p.tMs)), Date.now()),
      ...(await neighbourDaysOf(tx, userId, fresh)),
    ]);
  }
  const { linked, unlinked } = await linkAll(tx, userId, judged.attach);
  const gapsStored = await storeGaps(tx, userId, deviceId, gaps, ranges);

  const outcomes = [...dropped, ...judged.outcomes].sort((a, b) => a.index - b.index);
  const count = (o: PointOutcome["outcome"]) => outcomes.filter((x) => x.outcome === o).length;
  const result: IngestResult = {
    uploadId,
    stored: count("stored"),
    duplicate: count("duplicate"),
    dropped: count("dropped"),
    linked,
    unlinked,
    gapsStored,
    gapsRejected: [...gapsRejected],
    outcomes,
  };
  logDroppedZones(judged.fresh, origin, uploadId);
  if (unlinked > 0) {
    logger.warn({ operation: "travtrack.points.unlinked", origin, uploadId, unlinked });
  }
  if (gapsRejected.length > 0) {
    // Counts per reason only: never the instants, which place a person in time.
    const byReason: Record<string, number> = {};
    for (const g of gapsRejected) byReason[g.code] = (byReason[g.code] ?? 0) + 1;
    logger.warn({ operation: "travtrack.points.gapsRejected", origin, uploadId, byReason });
  }
  if (uploadId !== null && hash !== null) {
    await tx.travTrackUpload.create({
      data: {
        userId,
        uploadId,
        payloadHash: hash,
        result: result as unknown as Prisma.InputJsonValue,
      },
    });
    await tx.travTrackUpload.deleteMany({
      where: { userId, createdAt: { lt: new Date(Date.now() - RECEIPT_DAYS * 86_400_000) } },
    });
  }
  if (input.afterIn) await input.afterIn(tx, result);
  return { result, replayed: false };
}

export type IngestInput = {
  userId: string;
  /** Where the points come from: `companion:<deviceId>`, `gpx:<importId>`, … */
  origin: string;
  deviceId: string;
  /**
   * The client's receipt id. `null` for a source without one (a file import):
   * no receipt is kept, and the origin's own ids and the position key still
   * make a repeat a duplicate.
   */
  uploadId: string | null;
  points: readonly Record<string, unknown>[];
  gaps?: readonly unknown[];
  /** Run inside this transaction instead of an own one (the caller holds it open). */
  outer?: DbTransaction;
  /** Runs first, under the lock; a throw aborts the upload and stores nothing. */
  fence?: (tx: DbTransaction) => Promise<void>;
  /** Runs last, in the same transaction: a caller's checkpoint commits with the points. */
  afterIn?: (tx: DbTransaction, result: IngestResult) => Promise<void>;
  /** The own transaction's timeout (default 60 s). */
  timeoutMs?: number;
  /** Bounds the wait for the account's lock and each statement (2×); unset waits as long as the timeout. */
  lockTimeoutMs?: number;
};

/**
 * The one ingest every TravTrack source goes through (TravTrack plan E8):
 * zone → deleted range → deleted point → duplicate, per point, whoever sent it.
 */
export async function ingestPoints(
  input: IngestInput
): Promise<{ result: IngestResult; replayed: boolean }> {
  const rawGaps = input.gaps ?? [];
  if (input.points.length === 0 && rawGaps.length === 0) {
    throw new AppError("An upload carries at least one point or one gap", 400, "VALIDATION_FAILED");
  }
  const { valid: gaps, rejected: gapsRejected } = parseGaps(rawGaps);
  const hash = input.uploadId === null ? null : payloadHash(input.points, rawGaps);
  if (input.outer) return ingestIn(input.outer, input, gaps, gapsRejected, hash);
  return prisma.$transaction((tx) => ingestIn(tx, input, gaps, gapsRejected, hash), {
    timeout: input.timeoutMs ?? 60_000,
  });
}

/** The Companion's upload: its device is its origin, its uploadId its receipt. */
export async function ingestTravTrackPoints(input: {
  userId: string;
  deviceId: string;
  uploadId: string;
  points: readonly Record<string, unknown>[];
  gaps?: readonly unknown[];
}): Promise<{ result: IngestResult; replayed: boolean }> {
  const done = await ingestPoints({ ...input, origin: `companion:${input.deviceId}` });
  // Stops become suggestions without the day being opened (visits/backgroundRuns.ts).
  if (done.result.stored > 0) {
    scheduleVisitRunAfterUpload(input.userId);
    scheduleTimeAtPlacesRun(input.userId);
  }
  return done;
}
