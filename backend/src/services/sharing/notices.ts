import { prisma } from "../../db";
import { AppError } from "../../middleware/errorHandler";
import type { Prisma } from "../../prisma";
import {
  shareEntityTypeSchema,
  shareNoticeKindSchema,
  type ShareEntityType,
  type ShareNoticeKind,
} from "../../schemas/sharing";
import { z } from "../../schemas/zod";
import { noticeChanges, type NoticeChange } from "./noticeChanges";
import { PERSON_SELECT, toPerson, type SharePerson } from "./people";
import { twinStates, withLabel } from "./twinState";

/**
 * The sharing half of the Posteingang (the fourth inbox source): consent
 * requests waiting for the caller's answer, and notices about shared trips.
 */

export interface ShareNoticeView {
  id: string;
  kind: ShareNoticeKind;
  entityType: ShareEntityType | null;
  entityKey: string | null;
  after: Prisma.JsonValue | null;
  createdAt: string;
  readAt: string | null;
  /** When the recipient undid the change (S2) — or, on a `deleted` notice, deleted their own copy; null otherwise. */
  undoneAt: string | null;
  actor: SharePerson | null;
  /**
   * A person on another server who made the change (F-S4d), as their server names them — shown
   * as „Ben (andere.instanz.tld)". Null for a change made here.
   */
  remoteActor: RemoteActorView | null;
  /** For `updated`: every changed fact, old and new; for `conflict`: mine, then theirs. */
  changes: NoticeChange[];
  /**
   * An open twin notice whose reader holds the smaller key: only the other side can link, so the
   * merge button gives way to "waiting for the other side" (forgejo#453). False otherwise.
   */
  waitingForPeer: boolean;
  /** An open twin notice whose two entries are the same by name and day: the bulk merge takes it. */
  identicalTwin: boolean;
}

export interface RemoteActorView {
  displayName: string;
  origin: string;
  /** The server that relayed the change here, when it is not the author's own (the home). */
  via?: string;
}

const remoteActorSchema = z.object({
  displayName: z.string(),
  origin: z.string(),
  via: z.string().optional(),
});

/** The name a notice kept of a remote author, else the pairing it came through. */
export function remoteActorOf(
  after: Prisma.JsonValue | null,
  pairing: { displayName: string; origin: string } | null
): RemoteActorView | null {
  const kept =
    after && typeof after === "object" && !Array.isArray(after)
      ? remoteActorSchema.safeParse(after.remoteActor)
      : null;
  if (kept?.success) return kept.data;
  return pairing ? { displayName: pairing.displayName, origin: pairing.origin } : null;
}

/** Up to this many notices per list answer; the inbox shows the newest. */
const NOTICE_CAP = 200;

/**
 * The notices that still count on the inbox badge: unread, and not undone (an undo stamps
 * `readAt` too, so the second clause only guards the odd row). The count reads this one
 * predicate, so the badge cannot drift from the inbox (forgejo#441).
 */
export function unreadNoticeWhere(userId: string): {
  userId: string;
  readAt: null;
  undoneAt: null;
} {
  return { userId, readAt: null, undoneAt: null };
}

export interface NoticeList {
  notices: ShareNoticeView[];
  /** Every notice the account holds; `shown` is how many the capped answer carries. */
  total: number;
  shown: number;
  cap: number;
  /**
   * Every notice that still counts on the badge — `unreadNoticeWhere`, uncapped — so a client
   * can show the same number as `/inbox/count` without counting the capped page (forgejo#441).
   */
  unreadTotal: number;
}

/** The notices alone; the inbox route answers `listNoticePage`. */
export async function listNotices(userId: string): Promise<ShareNoticeView[]> {
  return (await listNoticePage(userId)).notices;
}

export async function listNoticePage(userId: string): Promise<NoticeList> {
  const [total, unreadTotal, rows] = await Promise.all([
    prisma.shareNotice.count({ where: { userId } }),
    prisma.shareNotice.count({ where: unreadNoticeWhere(userId) }),
    prisma.shareNotice.findMany({
      where: { userId },
      include: {
        actor: { select: PERSON_SELECT },
        remoteActor: { select: { displayName: true, origin: true } },
      },
      orderBy: { createdAt: "desc" },
      take: NOTICE_CAP,
    }),
  ]);
  const states = await twinStates(prisma, userId, rows);
  const notices = rows.map((row) => ({
    id: row.id,
    // A value the database refuses cannot be read either; a parse failure is a
    // 500 with the value in the log, never a silently dropped notice.
    kind: shareNoticeKindSchema.parse(row.kind),
    entityType: row.entityType === null ? null : shareEntityTypeSchema.parse(row.entityType),
    // An entry notice's key is a share key — never sent (wireGuard.ts). A
    // `trip` notice's key is the recipient's own trip id.
    entityKey: row.entityType === "trip" ? row.entityKey : null,
    // Twin notices written before forgejo#453 carry no label; the stored source names the entry.
    after: withLabel(row.after),
    createdAt: row.createdAt.toISOString(),
    readAt: row.readAt?.toISOString() ?? null,
    undoneAt: row.undoneAt?.toISOString() ?? null,
    actor: row.actor ? toPerson(row.actor) : null,
    remoteActor: row.actor ? null : remoteActorOf(row.after, row.remoteActor),
    changes:
      row.kind === "updated" || row.kind === "conflict" ? noticeChanges(row.before, row.after) : [],
    waitingForPeer: states.get(row.id)?.waitingForPeer ?? false,
    identicalTwin: !!states.get(row.id)?.identical && !states.get(row.id)?.waitingForPeer,
  }));
  return { notices, total, shown: notices.length, cap: NOTICE_CAP, unreadTotal };
}

export async function markNoticeRead(userId: string, noticeId: string): Promise<void> {
  const result = await prisma.shareNotice.updateMany({
    where: { id: noticeId, userId, readAt: null },
    data: { readAt: new Date() },
  });
  if (result.count === 0) {
    const exists = await prisma.shareNotice.count({ where: { id: noticeId, userId } });
    if (!exists) throw new AppError("Notice not found", 404, "SHARE_NOTICE_NOT_FOUND");
  }
}

/** The inbox badge's share: open consent requests plus unread notices. */
export async function inboxCount(userId: string): Promise<number> {
  const [requests, notices] = await Promise.all([
    prisma.shareConsent.count({ where: { targetId: userId, status: "pending" } }),
    prisma.shareNotice.count({ where: unreadNoticeWhere(userId) }),
  ]);
  return requests + notices;
}
