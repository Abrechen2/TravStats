import { prisma } from "../../db";
import { propagateDeletes, SHARE_TX_TIMEOUT_MS, shareSnapshots } from "../sharing/propagate";
import logger from "../../utils/logger";
import { AppError } from "../../middleware/errorHandler";
import {
  IMPORT_SOURCES,
  type LodgingImportBatchSummary,
  type LodgingImportSource,
} from "../../schemas/lodgingImport";

/** The column is a plain String; narrow it back to the union on the way out. */
function asSource(value: string): LodgingImportSource {
  return (IMPORT_SOURCES as readonly string[]).includes(value)
    ? (value as LodgingImportSource)
    : "csv";
}

export async function listLodgingImportBatches(
  userId: string
): Promise<LodgingImportBatchSummary[]> {
  // This is the LODGING log. Filtering on the user alone listed the flight
  // and cruise imports here too, and the revert below then deleted a flight
  // batch it knew nothing about — leaving the flights orphaned of their undo
  // record (AUD-046).
  const batches = await prisma.importBatch.findMany({
    where: { userId, domain: "lodging" },
    orderBy: { createdAt: "desc" },
    include: { _count: { select: { lodgings: true, stays: true } } },
  });

  return batches.map((b) => ({
    id: b.id,
    source: asSource(b.source),
    fileName: b.fileName,
    createdAt: b.createdAt.toISOString(),
    lodgingCount: b._count.lodgings,
    stayCount: b._count.stays,
  }));
}

export interface RevertResult {
  deletedLodgings: number;
  deletedStays: number;
  detachedLodgings: number;
}

/**
 * Revert an import as a unit (spec §5). Deletes ONLY what this batch created.
 *
 * `LodgingStay.lodging` is `onDelete: Cascade` (schema.prisma) — deleting a
 * batch-created `Lodging` would cascade-delete EVERY stay under it, including
 * ones this batch never created: a stay the user added by hand afterwards
 * (`batchId = null`), or a stay committed by a LATER batch that matched this
 * lodging via `matchedLodgingId` (`createStay` stamps the CURRENT batch's id,
 * so that stay carries a different `batchId`). So a batch-created lodging is
 * only deleted if NO stays remain attached to it once this batch's own stays
 * are gone; if any stay survives (another batch's, or hand-made), the lodging
 * survives too and is merely detached (`batchId = null`) — none of its other
 * fields are touched. The same holds for photos and memberships the user
 * added to the house after the import (AUD-047).
 *
 * Runs as one interactive transaction (`$transaction(async (tx) => ...)`, not
 * the array form) because "which lodgings still have stays" must be queried
 * AFTER this batch's stays are deleted but BEFORE anything commits — the
 * array form can't branch on an intermediate result, and running that query
 * outside the transaction would race a concurrent write. Runs at
 * `Serializable` isolation (not the Postgres default READ COMMITTED) to
 * close that same TOCTOU window against a concurrent
 * `POST /lodgings/:id/stays`: without it, a stay attached to a batch-created
 * lodging between the stays count and the delete would still be visible as
 * "zero stays remaining" here and get cascade-deleted once this transaction
 * commits — exactly the data loss this function exists to prevent.
 *
 * Ownership check: `batchId` is client-supplied. `LodgingImportBatch` has its
 * own `userId` column with no compound FK to the caller — a plain existence
 * check would let user A revert user B's batch (same class of IDOR Task 7
 * fixed for `matchedLodgingId`). The `findFirst({ id, userId })` lookup runs
 * INSIDE the transaction, scoped to this user, before anything is read or
 * deleted; a batch that doesn't match either condition throws the friendly
 * 404 (indistinguishable from "batch doesn't exist") instead of surfacing a
 * raw Prisma P2025 if a concurrent request reverted the same batch first.
 */
/** How long the revert waits for a pool connection before giving up. */
const REVERT_MAX_WAIT_MS = 10_000;

export async function revertLodgingImportBatch(
  userId: string,
  batchId: string
): Promise<RevertResult> {
  const result = await prisma.$transaction(
    async (tx) => {
      // Scoped to the domain as well as the user: a flight batch reverted
      // through this path lost its log row while its flights stayed (AUD-046).
      const batch = await tx.importBatch.findFirst({
        where: { id: batchId, userId, domain: "lodging" },
      });
      if (!batch) throw new AppError("Import batch not found", 404);

      // Stays of a shared trip among them: the other members are told.
      const keyed = await tx.lodgingStay.findMany({
        where: { userId, batchId, shareKey: { not: null } },
        select: { id: true },
      });
      const gone = await shareSnapshots(
        tx,
        "lodgingStay",
        keyed.map((s) => s.id)
      );
      const stays = await tx.lodgingStay.deleteMany({ where: { userId, batchId } });
      await propagateDeletes(tx, userId, [...gone.values()]);

      // A house is "empty" only when NOTHING the user added afterwards hangs
      // from it. Stays were the only thing counted, so a hotel the import
      // created and the user then photographed was deleted with its photos —
      // "deletes only what this batch created" held for the stay and not for
      // the picture (AUD-047). Photos and loyalty memberships are the two
      // things a user curates on a house itself; either one keeps it.
      const batchLodgings = await tx.lodging.findMany({
        where: { userId, batchId },
        select: {
          id: true,
          _count: { select: { stays: true, photos: true, membershipLinks: true } },
        },
      });
      const isEmpty = (l: (typeof batchLodgings)[number]): boolean =>
        l._count.stays === 0 && l._count.photos === 0 && l._count.membershipLinks === 0;
      const emptyIds = batchLodgings.filter(isEmpty).map((l) => l.id);
      const occupiedIds = batchLodgings.filter((l) => !isEmpty(l)).map((l) => l.id);

      // There is deliberately NO photo-file rescue here, and there used to be
      // one. It read the filenames of `emptyIds` before the delete so they
      // could be unlinked after the commit (AUD-042) — but `isEmpty` above
      // requires `_count.photos === 0`, so a house that reaches `emptyIds`
      // has no photo rows and the collector could only ever return an empty
      // list (data-integrity audit 2026-09-19, finding 8). The code ran on
      // every revert, cost a query, and read as a guarantee it was not making.
      // A house WITH photographs is detached instead of deleted, which is
      // exactly why nothing needs cleaning up.
      // share-exempt: deletes houses this batch created that nothing hangs from — a shared stay's house is never empty
      const lodgings = emptyIds.length
        ? await tx.lodging.deleteMany({ where: { id: { in: emptyIds } } })
        : { count: 0 };
      // share-exempt: clears the batch link of an occupied house — import bookkeeping, not a fact
      const detached = occupiedIds.length
        ? await tx.lodging.updateMany({
            where: { id: { in: occupiedIds } },
            data: { batchId: null },
          })
        : { count: 0 };

      await tx.importBatch.delete({ where: { id: batchId } });

      return {
        deletedStays: stays.count,
        deletedLodgings: lodgings.count,
        detachedLodgings: detached.count,
      };
    },
    // The share deletes run inside this transaction, so it takes the share
    // transactions' limit. It also waits longer than Prisma's 2 s for a
    // connection: right after a commit the import's background backfill and
    // data-quality checks still hold pool connections, and the revert failed
    // with P2028 — a 500 with nothing reverted — instead of waiting its turn.
    { isolationLevel: "Serializable", timeout: SHARE_TX_TIMEOUT_MS, maxWait: REVERT_MAX_WAIT_MS }
  );

  logger.info(
    {
      operation: "lodging_import_revert",
      userId,
      batchId,
      deletedStays: result.deletedStays,
      deletedLodgings: result.deletedLodgings,
      detachedLodgings: result.detachedLodgings,
    },
    "Lodging import batch reverted"
  );

  return result;
}
