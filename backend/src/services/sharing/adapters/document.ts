import type { DbTransaction } from "../../../db";
import type { Document, DocumentLink, Prisma } from "../../../prisma";
import type { EntryType } from "../../documents/documentFormats";
import { projectPrimary, targetColumns } from "../../documents/documentLinks";
import { findByUserKey } from "../keyOps";
import type { ShareDelegate } from "../shareTypes";
import {
  DOCUMENT_FACT_FIELDS,
  DOCUMENT_MUTABLE_FIELDS,
  documentFacts,
  type DocumentFactField,
} from "../facts";
import { receiverDocument } from "../documents/receive";
import { joinLabel, plainData, type EntityAdapter, type SharedRow } from "./types";

/**
 * A document in a linked trip (owner, 2026-11-29). The shareable row is the document's LINK to a
 * shared entry or to the shared trip; the facts are the document's. The entry travels by its share
 * key (`entryRef`) and is resolved in each account to that account's copy; with none there, the
 * copy is filed with the trip itself. The bytes are the receiver's own document: one it already
 * holds with the same hash, or one staged for it by `documents/transfer.ts` before the confirming
 * transaction — never fetched in here.
 */

export interface DocumentEntryRef {
  table: ShareDelegate;
  key: string;
}

/** A link target that travels: column → its relation, share delegate and document entry type. */
const TARGETS = [
  { column: "flightId", relation: "flight", table: "flight", type: "flight" },
  { column: "cruiseId", relation: "cruise", table: "cruise", type: "cruise" },
  { column: "lodgingStayId", relation: "lodgingStay", table: "lodgingStay", type: "lodgingStay" },
  { column: "placeVisitId", relation: "placeVisit", table: "placeVisit", type: "placeVisit" },
  { column: "railJourneyId", relation: "railJourney", table: "railJourney", type: "railJourney" },
  {
    column: "rentalBookingId",
    relation: "rentalBooking",
    table: "rentalBooking",
    type: "rentalBooking",
  },
  { column: "busJourneyId", relation: "busJourney", table: "busJourney", type: "busJourney" },
  {
    column: "ferryJourneyId",
    relation: "ferryJourney",
    table: "ferryJourney",
    type: "ferryJourney",
  },
  { column: "tripRouteId", relation: "tripRoute", table: "tripRoute", type: "tour" },
] as const satisfies readonly {
  column: keyof DocumentLink;
  relation: string;
  table: ShareDelegate;
  type: EntryType;
}[];

/** Delegates a document's `entryRef` may name. */
export const DOCUMENT_REF_TABLES: ReadonlySet<ShareDelegate> = new Set(TARGETS.map((t) => t.table));

const ENTRY_SELECT = { select: { tripId: true, shareKey: true } } as const;
const INCLUDE = {
  document: true,
  flight: ENTRY_SELECT,
  cruise: ENTRY_SELECT,
  lodgingStay: ENTRY_SELECT,
  // `purpose`: a document on a held business visit waits with it (business/gate.ts).
  placeVisit: {
    select: { tripId: true, shareKey: true, purpose: true, businessHold: { select: { id: true } } },
  },
  railJourney: ENTRY_SELECT,
  rentalBooking: ENTRY_SELECT,
  busJourney: ENTRY_SELECT,
  ferryJourney: ENTRY_SELECT,
  tripRoute: ENTRY_SELECT,
} as const;
type LinkRow = Prisma.DocumentLinkGetPayload<{ include: typeof INCLUDE }>;
type EntrySlice = { tripId: string | null; shareKey: string | null } | null;

/** The trip a link belongs to and the entry it names, by share key. */
function placeOf(row: LinkRow): { tripId: string | null; ref: DocumentEntryRef | null } {
  if (row.tripId) return { tripId: row.tripId, ref: null };
  for (const t of TARGETS) {
    const entry = (row as unknown as Record<string, EntrySlice>)[t.relation];
    if (row[t.column] && entry)
      return {
        tripId: entry.tripId,
        ref: entry.shareKey ? { table: t.table, key: entry.shareKey } : null,
      };
  }
  return { tripId: null, ref: null };
}

/** What the inbox and a pending create call the document. */
export function documentLabel(facts: Pick<Document, "originalName" | "format">): string {
  return joinLabel(facts.originalName ?? null) || `${facts.format.toUpperCase()}`;
}

/** Filed on a business visit that is held, kept private or not shared (yet). */
const onHeldVisit = (row: LinkRow): boolean =>
  row.placeVisit !== null &&
  (row.placeVisit.businessHold !== null ||
    (row.placeVisit.purpose === "business" && row.placeVisit.shareKey === null));

function linkRow(row: LinkRow): SharedRow {
  const at = placeOf(row);
  return {
    id: row.id,
    userId: row.userId ?? row.document.userId,
    tripId: at.tripId,
    shareKey: row.shareKey,
    facts: { ...documentFacts(row.document), entryRef: at.ref },
    label: documentLabel(row.document),
    zones: {},
    // An expense's receipt stays private: expenses are not shared. A document on a business visit
    // that is held, kept private or not shared (yet) stays with it (business/gate.ts).
    excluded: row.tripExpenseId !== null || onHeldVisit(row),
    withheld: onHeldVisit(row),
  };
}

/** A link on a trip of `groupId`: the trip itself, or an entry filed on one. */
export function documentLinkInGroup(groupId: string): Prisma.DocumentLinkWhereInput {
  const on = { trip: { shareGroupId: groupId } };
  return {
    OR: [on, ...TARGETS.map((t) => ({ [t.relation]: on }) as Prisma.DocumentLinkWhereInput)],
  };
}

/** The target `ref` resolves to in `userId`'s account, else the trip. */
async function targetOf(
  c: DbTransaction,
  ref: DocumentEntryRef | null | undefined,
  userId: string,
  tripId: string
): Promise<{ type: EntryType; id: string }> {
  const t = ref ? TARGETS.find((x) => x.table === ref.table) : undefined;
  const found = t && ref ? await findByUserKey(c, t.table, userId, ref.key) : null;
  return t && found ? { type: t.type, id: found.id } : { type: "trip", id: tripId };
}

const factsOf = (row: SharedRow) => row.facts as Pick<Document, DocumentFactField>;

export const documentAdapter: EntityAdapter = {
  entity: "document",
  fields: [...DOCUMENT_FACT_FIELDS, "entryRef"],
  async load(c, ids) {
    const rows = await c.documentLink.findMany({
      where: { id: { in: [...ids] } },
      include: INCLUDE,
    });
    return rows.map(linkRow);
  },
  async copiesOf(c, shareKey, groupId) {
    const rows = await c.documentLink.findMany({
      where: { shareKey, ...documentLinkInGroup(groupId) },
      include: INCLUDE,
    });
    return rows.map(linkRow);
  },
  async setKey(c, id, key) {
    await c.documentLink.update({ where: { id }, data: { shareKey: key } });
  },
  async createCopy(c, source, recipientId, recipientTripId) {
    const documentId = await receiverDocument(c, recipientId, factsOf(source));
    const target = await targetOf(
      c,
      source.facts.entryRef as DocumentEntryRef | null,
      recipientId,
      recipientTripId
    );
    // The receiver may hold this document filed there already (the same bytes): that link takes
    // the key instead of a second one to the same target.
    const column = targetColumns(target);
    const same = await c.documentLink.findFirst({
      where: { documentId, ...column },
      select: { id: true, shareKey: true },
    });
    if (same && !same.shareKey) {
      await c.documentLink.update({ where: { id: same.id }, data: { shareKey: source.shareKey } });
      return same.id;
    }
    // Filed there already under another shared link (two links that both fall back to the trip):
    // that link stands for it — a second link to the same target cannot exist.
    if (same) return same.id;
    const primary = await c.documentLink.count({ where: { documentId, role: "primary" } });
    const link = await c.documentLink.create({
      data: {
        documentId,
        ...column,
        role: primary > 0 ? "covers" : "primary",
        provenance: "shared",
        shareKey: source.shareKey,
      },
      select: { id: true },
    });
    await projectPrimary(c, documentId);
    return link.id;
  },
  async apply(c, copy, values, keys) {
    const link = await c.documentLink.findUniqueOrThrow({ where: { id: copy.id } });
    const data = plainData(values, keys, DOCUMENT_MUTABLE_FIELDS) as Prisma.DocumentUpdateInput;
    if (Object.keys(data).length > 0)
      await c.document.update({ where: { id: link.documentId }, data });
    if (!keys.includes("entryRef")) return;
    const trip = copy.tripId ?? (await tripOfLink(c, link));
    if (!trip) return;
    const target = await targetOf(c, values.entryRef as DocumentEntryRef | null, copy.userId, trip);
    const column = targetColumns(target);
    // The document is filed there already through another link: that one stays, this one goes.
    const twin = await c.documentLink.findFirst({
      where: { documentId: link.documentId, ...column, id: { not: link.id } },
      select: { id: true },
    });
    if (twin) {
      await c.documentLink.delete({ where: { id: link.id } });
      // A twin that is itself a shared link keeps its own key; an unkeyed one takes this one.
      const twinKey = await c.documentLink.findUnique({
        where: { id: twin.id },
        select: { shareKey: true },
      });
      if (!twinKey?.shareKey)
        await c.documentLink.update({ where: { id: twin.id }, data: { shareKey: link.shareKey } });
    } else await c.documentLink.update({ where: { id: link.id }, data: column });
    await projectPrimary(c, link.documentId);
  },
  async remove(c, id) {
    const link = await c.documentLink.findUnique({ where: { id }, select: { documentId: true } });
    if (!link) return;
    await c.documentLink.delete({ where: { id } });
    await projectPrimary(c, link.documentId);
  },
};

/** The trip of a link that names an entry, read again (a copy without a trip in its row). */
async function tripOfLink(c: DbTransaction, link: DocumentLink): Promise<string | null> {
  const [row] = await documentAdapter.load(c, [link.id]);
  return row?.tripId ?? null;
}
