import { prisma, type DbTransaction } from "../../../db";
import type { Prisma } from "../../../prisma";
import type { ShareEntity } from "../adapters";
import { groupValue, shortValue, type LinkValue } from "../linkPreview";
import { remoteActorOf, type RemoteActorView } from "../notices";
import { PERSON_SELECT, toPerson, type SharePerson } from "../people";
import { ownCopyOf, readUpdate } from "./changes";
import { entryDayOf } from "./entryDay";
import { isMootUpdate } from "./moot";
import { revivedRecord } from "../factValues";

/**
 * The pending items as the inbox shows them (owner, 2026-11-28): one per trip and sender —
 * „Herbert hat 3 Änderungen an „Florida 2009“" — with a readable line per entry and fact group.
 */

export type PendingChangeKind = "update" | "create" | "delete";

export interface PendingChangeView {
  /** What the per-change endpoints take. */
  id: string;
  kind: PendingChangeKind;
  entityType: ShareEntity;
  /** The recipient's own entry, when they hold one (update, delete). */
  entryId: string | null;
  label: string | null;
  /** update: the fact group (`departureTime`, `geometry`, a fact's name). */
  field: string | null;
  /** update: the recipient's value now, and the incoming one; a line by its quality. */
  here: LinkValue | null;
  there: LinkValue | null;
  /** update: both values unrounded — what to show when the two would read the same. */
  exact: { here: string; there: string } | null;
  /** Taking it would make the entry worse; pre-unticked, skipped by "apply all". */
  downgrade: boolean;
  /** Both edited it: the person picks one of the two values. */
  conflict: boolean;
  /** delete: why the entry left the sender's trip. */
  reason: "deleted" | "movedOut" | null;
  /** update: nothing a person could see (equal facts, or a point under 100 m away); server-judged. */
  moot: boolean;
  /** create of a shared document (2026-11-29): its name, format and size; the bytes come on apply. */
  document?: { name: string | null; format: string; sizeBytes: number } | null;
  /** create: the day the entry lands on, so the inbox can warn when it lies far outside the trip's dates (forgejo#469). */
  entryDay?: string | null;
}

export interface PendingItemView {
  id: string;
  tripId: string;
  tripName: string | null;
  /** The receiving trip's own dates (`YYYY-MM-DD`), when it has them — for the far-entry warning. */
  tripStartDay?: string | null;
  tripEndDay?: string | null;
  actor: SharePerson | null;
  remoteActor: RemoteActorView | null;
  createdAt: string;
  updatedAt: string;
  decidedAt: string | null;
  applied: number;
  rejected: number;
  /** Open, and every change moot: the inbox closes it by keeping the reader's own values. */
  moot: boolean;
  changes: PendingChangeView[];
}

/** Handled items kept in the answer for the "Erledigt" box. */
const HANDLED_CAP = 30;

const asObject = (v: Prisma.JsonValue | null | undefined): Prisma.JsonObject =>
  v && typeof v === "object" && !Array.isArray(v) ? v : {};

type ItemRow = Prisma.SharePendingItemGetPayload<{ include: { changes: true } }>;
type ChangeRow = ItemRow["changes"][number];

const base = (row: ChangeRow) => ({
  entityType: row.entityType as ShareEntity,
  label: row.label,
  field: null,
  here: null,
  there: null,
  exact: null,
  downgrade: false,
  conflict: false,
  reason: null,
  moot: false,
});

/** What a pending document create shows: "Dokument: Rechnung.pdf (PDF, 230 KB)". */
function documentOf(row: ChangeRow): PendingChangeView["document"] {
  const facts = asObject(asObject(row.after).facts as Prisma.JsonValue);
  return {
    name: typeof facts.originalName === "string" ? facts.originalName : null,
    format: typeof facts.format === "string" ? facts.format : "",
    sizeBytes: typeof facts.sizeBytes === "number" ? facts.sizeBytes : 0,
  };
}

async function changeViews(
  c: DbTransaction,
  item: ItemRow,
  row: ChangeRow
): Promise<PendingChangeView[]> {
  const entity = row.entityType as ShareEntity;
  if (row.kind === "create")
    return [
      {
        ...base(row),
        id: row.id,
        kind: "create",
        entryId: null,
        entryDay: entryDayOf(entity, revivedRecord(asObject(row.after).facts as Prisma.JsonValue)),
        ...(entity === "document" ? { document: documentOf(row) } : {}),
      },
    ];
  const copy = await ownCopyOf(c, item.userId, item.groupId, entity, row.entityKey);
  if (row.kind === "delete") {
    // Their own copy is gone already: nothing left to decide.
    if (!copy) return [];
    const reason = asObject(row.after).reason === "movedOut" ? "movedOut" : "deleted";
    return [{ ...base(row), id: row.id, kind: "delete", entryId: copy.id, reason }];
  }
  if (!copy) return [];
  const read = readUpdate(row, copy);
  return read.groups.map((g) => {
    const first = g.group.group.fields[0] as string;
    return {
      ...base(row),
      id: g.id,
      kind: "update" as const,
      entryId: copy.id,
      label: row.label ?? copy.label,
      field: g.group.group.id,
      here: groupValue(g.group.group, copy.facts, copy.zones),
      there: groupValue(g.group.group, read.merged, copy.zones),
      exact: { here: shortValue(copy.facts[first]), there: shortValue(read.merged[first]) },
      downgrade: g.downgrade,
      conflict: g.conflict,
      moot: isMootUpdate(g, copy.facts, read.merged),
    };
  });
}

/** A trip's own local day, the anchor date only as the fallback (as `linkProposals` reads it). */
export function tripDay(
  trip:
    | { startDay: Date | null; endDay: Date | null; startDate: Date | null; endDate: Date | null }
    | undefined,
  end: "start" | "end"
): string | null {
  const d = end === "start" ? (trip?.startDay ?? trip?.startDate) : (trip?.endDay ?? trip?.endDate);
  return d ? d.toISOString().slice(0, 10) : null;
}

async function people(ids: string[]) {
  if (ids.length === 0) return new Map<string, SharePerson>();
  const users = await prisma.user.findMany({ where: { id: { in: ids } }, select: PERSON_SELECT });
  return new Map(users.map((u) => [u.id, toPerson(u)]));
}

async function viewsOf(c: DbTransaction, items: ItemRow[]): Promise<PendingItemView[]> {
  const authors = items.map((i) => asObject(i.author));
  const userIds = authors.flatMap((a) =>
    a.kind === "user" && typeof a.id === "string" ? [a.id] : []
  );
  const [byId, trips] = await Promise.all([
    people([...new Set(userIds)]),
    c.trip.findMany({
      where: { id: { in: [...new Set(items.map((i) => i.tripId))] } },
      select: {
        id: true,
        name: true,
        startDay: true,
        endDay: true,
        startDate: true,
        endDate: true,
      },
    }),
  ]);
  const tripName = new Map(trips.map((t) => [t.id, t.name]));
  const tripById = new Map(trips.map((t) => [t.id, t]));
  const out: PendingItemView[] = [];
  for (const [i, item] of items.entries()) {
    const author = authors[i];
    const changes = item.handledAt
      ? []
      : (await Promise.all(item.changes.map((row) => changeViews(c, item, row)))).flat();
    // An open item whose changes all became moot (the copy took the values, or is gone).
    if (!item.handledAt && changes.length === 0) continue;
    out.push({
      id: item.id,
      tripId: item.tripId,
      tripName: tripName.get(item.tripId) ?? null,
      tripStartDay: tripDay(tripById.get(item.tripId), "start"),
      tripEndDay: tripDay(tripById.get(item.tripId), "end"),
      actor: author.kind === "user" ? (byId.get(author.id as string) ?? null) : null,
      remoteActor:
        author.kind === "remote"
          ? remoteActorOf({ remoteActor: author } as Prisma.JsonObject, null)
          : null,
      createdAt: item.createdAt.toISOString(),
      updatedAt: item.updatedAt.toISOString(),
      decidedAt: item.handledAt?.toISOString() ?? null,
      applied: item.applied,
      rejected: item.rejected,
      moot: !item.handledAt && changes.length > 0 && changes.every((c) => c.moot),
      changes,
    });
  }
  return out;
}

export async function listPendingItems(userId: string): Promise<PendingItemView[]> {
  const [open, handled] = await Promise.all([
    prisma.sharePendingItem.findMany({
      where: { userId, handledAt: null },
      include: { changes: { orderBy: { createdAt: "asc" } } },
      orderBy: { updatedAt: "desc" },
    }),
    prisma.sharePendingItem.findMany({
      where: { userId, handledAt: { not: null } },
      include: { changes: true },
      orderBy: { handledAt: "desc" },
      take: HANDLED_CAP,
    }),
  ]);
  return viewsOf(prisma as unknown as DbTransaction, [...open, ...handled]);
}

export async function pendingItemView(
  c: DbTransaction,
  userId: string,
  itemId: string
): Promise<PendingItemView | null> {
  const item = await c.sharePendingItem.findFirst({
    where: { id: itemId, userId },
    include: { changes: { orderBy: { createdAt: "asc" } } },
  });
  if (!item) return null;
  return (await viewsOf(c, [item]))[0] ?? null;
}

/**
 * The inbox badge's share: open items, one per trip and sender however many changes they hold —
 * counted as the list shows them, so an item whose changes all became moot is not counted.
 */
export async function pendingItemCount(userId: string): Promise<number> {
  const open = await prisma.sharePendingItem.findMany({
    where: { userId, handledAt: null, changes: { some: {} } },
    include: { changes: true },
  });
  if (open.length === 0) return 0;
  return (await viewsOf(prisma as unknown as DbTransaction, open)).length;
}
