import { z } from "zod";
import type { DbTransaction } from "../../db";
import { SHARED_SOURCE, SHARE_TYPES, type ShareEntity } from "./shareTypes";

/**
 * Was this keyed row created by the share in this account (a copy), or is it the account's own
 * entry that only took the key (joined, or moved in by a version before 2026-11-28)?
 *
 * "Delete your copy too" may delete only the first kind: on 2026-11-28 it deleted 25 of a
 * person's original flights that an accept had moved into the shared trip. Three signals, each
 * of which can only err towards keeping a row:
 * 1. a notice of the share records this very row as joined or moved in;
 * 2. the type carries a provenance column (flight, cruise) and it is not the share's marker;
 * 3. (types without that column) the row is older than the share group itself — every copy is
 *    created after its group; an own row joined later has a notice (signal 1).
 */
export interface OwnOriginal {
  /** The trip it came from, when a notice names one that still exists; else it stays put. */
  backTripId: string | null;
  /** The notice that recorded the join or move, if any. */
  joinNoticeId: string | null;
}

const joinSchema = z.object({
  entryId: z.string(),
  joined: z.literal(true).optional(),
  movedFrom: z.object({ tripId: z.string() }).optional(),
});

/** Types whose copy carries `dataSource: "shared"` (adapters `flat.ts` flight, `cruise.ts`). */
const MARKED: ReadonlySet<ShareEntity> = new Set(["flight", "cruise"]);

interface RowInfo {
  createdAt: Date;
  dataSource?: string | null;
}
type InfoDelegate = {
  findUnique(args: {
    where: { id: string };
    select: Record<string, true>;
  }): Promise<RowInfo | null>;
};

export async function ownOriginalOf(
  tx: DbTransaction,
  userId: string,
  entity: ShareEntity,
  row: { id: string; shareKey: string | null },
  groupId: string | null
): Promise<OwnOriginal | null> {
  const notices = await tx.shareNotice.findMany({
    where: {
      userId,
      kind: "created",
      entityType: entity,
      entityKey: row.shareKey,
      after: { path: ["entryId"], equals: row.id },
    },
    select: { id: true, after: true },
  });
  for (const notice of notices) {
    const parsed = joinSchema.safeParse(notice.after);
    if (!parsed.success || (!parsed.data.joined && !parsed.data.movedFrom)) continue;
    const from = parsed.data.movedFrom?.tripId;
    const back = from
      ? await tx.trip.findFirst({ where: { id: from, userId }, select: { id: true } })
      : null;
    return { backTripId: back?.id ?? null, joinNoticeId: notice.id };
  }

  const delegate = (tx as unknown as Record<string, InfoDelegate>)[SHARE_TYPES[entity].delegate];
  const info = await delegate.findUnique({
    where: { id: row.id },
    select: MARKED.has(entity) ? { createdAt: true, dataSource: true } : { createdAt: true },
  });
  if (!info) return null;
  if (MARKED.has(entity)) {
    return info.dataSource === SHARED_SOURCE ? null : { backTripId: null, joinNoticeId: null };
  }
  const group = groupId
    ? await tx.tripShareGroup.findUnique({ where: { id: groupId }, select: { createdAt: true } })
    : null;
  if (group && info.createdAt < group.createdAt) return { backTripId: null, joinNoticeId: null };
  return null;
}
