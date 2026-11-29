import { typeAllowedToRemote } from "../typePrefs";
import { createHash } from "crypto";

import { prisma, type DbTransaction } from "../../../db";
import logger from "../../../utils/logger";
import { Prisma } from "../../../prisma";
import {
  MAX_ENTRIES_PER_TRIP,
  MAX_OFFER_PREVIEW_PAGES,
  offerPreviewReplySchema,
  type OfferPreview,
  type OfferPreviewReply,
} from "../../../schemas/tripSharePeer";
import { exchange } from "../../federation/security";
import { restatusTrips } from "../../trip/restatusTrips";
import { ADAPTERS } from "../adapters";
import { findByUserKey } from "../keyOps";
import {
  planLink,
  type LinkDecision,
  type LinkPair,
  type LinkPlan,
  type LinkRow,
} from "../linkMatch";
import {
  describePlan,
  rankCandidates,
  tripRows,
  tripView,
  type LinkTripView,
} from "../linkPreview";
import {
  AWAITING_CONSENT,
  type LinkCandidates,
  type LinkPreviewAnswer,
  type LinkResult,
} from "../linkExisting";
import { settlePair, type LinkChoices } from "../linkSettle";
import { acceptedParties } from "../members";
import { SHARE_TX_TIMEOUT_MS } from "../propagate";
import { SHARE_TYPES, emptyCounts } from "../shareTypes";
import { requireTripFederation } from "./access";
import { ENTRIES_BYTES, chunkEntries, wireEntriesOf } from "./entries";
import { remoteShareError } from "./errors";
import { reacceptAfterRestore } from "./lifecycle";
import { answerTo, openOffer, storedOfferSchema, type OpenOffer } from "./offerInbox";
import { refusedThere } from "./offers";
import { LOCAL_ERROR, kindOf, requireAdmitted, unreachable } from "./peerCheck";
import { peerSupports } from "./peerFeatures";
import { linkedStateSchema, type LinkedState } from "./linkState";
import { addOneSided, tickedRows, type AddedEntry } from "../linkAdditions";
import { acceptOfferedRoster } from "./roster";
import { OFFER_PREVIEW_TRANSPORT, messageHeader, wireBytes } from "./transport";
import { ensureWirePorts, fromWireEntries, unknownCarriedPorts } from "./wire/decode";
import type { WireEntry } from "./wire/shapes";
import { compareWithoutLines, withoutLines } from "./previewLines";

/**
 * Linking an existing copy across servers (forgejo#440). The person holds a trip of their own
 * and is offered the same trip from another server. Instead of accepting it as a new trip:
 *
 * 1. their server asks the home for the offered entries (`offer-preview`, a read; the home answers
 *    only for an offer still waiting for that pairing) and compares them with the chosen trip —
 *    the dry run, nothing written;
 * 2. on the person's decision the chosen trip joins the group and every matched entry takes the
 *    home's key; the home is answered `accept` as for any accept. Entries only the home holds are
 *    remembered on the membership (`offer.linked.skip`) and never copied when the home sends them
 *    (`serveEntries`): linking creates nothing;
 * 3. after the answer, the decision settles the facts the pairs disagree in: `theirs` writes the
 *    home's values here, `mine` sends this side's values to the home as ordinary fact updates,
 *    `both` changes nothing.
 *
 * If the answer does not arrive, the keys and the group are taken back and the offer waits again.
 */

const NOT_OFFERED: OfferPreviewReply = { kind: "offer-preview-reply", status: "notOffered" };
const TOO_LARGE: OfferPreviewReply = { kind: "offer-preview-reply", status: "tooLarge" };

/** Home: the offered entries, for a pairing whose offer is still waiting for an answer. */
export async function serveOfferPreview(
  origin: string,
  body: OfferPreview
): Promise<OfferPreviewReply> {
  // An asker from before rc.53 reads strict shapes and would refuse the page over `notes` or a
  // place visit.
  const notes = await peerSupports(origin, "entry-notes").catch(() => false);
  const visits = await peerSupports(origin, "place-visits").catch(() => false);
  const documents = await peerSupports(origin, "share-documents").catch(() => false);
  return prisma.$transaction(async (tx) => {
    const group = await tx.tripShareGroup.findFirst({
      where: { federatedRef: body.groupRef, homeOrigin: null },
    });
    if (!group) return NOT_OFFERED;
    const member = await tx.tripShareRemoteMember.findFirst({
      where: {
        groupId: group.id,
        state: "invited",
        remote: { origin, channel: body.from, localChannel: body.to },
      },
      include: { remote: { select: { userId: true } } },
    });
    if (!member) return NOT_OFFERED;
    const trip = await tx.trip.findFirst({
      where: { userId: member.remote.userId, shareGroupId: group.id },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    if (!trip) return NOT_OFFERED;
    // Read only: the offer keyed the entries already (`buildOfferBody`).
    const read = await wireEntriesOf(tx, member.remote.userId, trip.id, { assign: false });
    const readable: WireEntry[] = [];
    for (const e of read)
      if (
        (visits || e.entity !== "placeVisit") &&
        (documents || e.entity !== "document") &&
        // A type switched off for this pairing ("Orte teilen") is not shown either.
        (await typeAllowedToRemote(tx, e.entity, member.remote.userId, member.remoteId))
      )
        readable.push(e);
    const entries = notes ? readable : readable.map(withoutNotes);
    const where = { origin, groupId: group.id, entries: entries.length };
    if (entries.length > MAX_ENTRIES_PER_TRIP)
      return tooLarge({ ...where, limit: "entries", max: MAX_ENTRIES_PER_TRIP });
    if (body.page === undefined) {
      const bytes = wireBytes(entries);
      return bytes > ENTRIES_BYTES
        ? tooLarge({ ...where, limit: "unpaged-bytes", bytes, max: ENTRIES_BYTES })
        : { kind: "offer-preview-reply", status: "ok", entries };
    }
    const reply = previewPage(entries, body.page, body.omitLines === true);
    if ("refused" in reply) return tooLarge({ ...where, ...reply.refused });
    return reply;
  });
}

function withoutNotes(entry: WireEntry): WireEntry {
  if (!("notes" in entry.facts)) return entry;
  const { notes: _notes, ...facts } = entry.facts;
  return { ...entry, facts };
}

const entryId = (e: { entity: string; shareKey: string }): string => `${e.entity}:${e.shareKey}`;

/** Why a preview is too large, with the numbers: the home logs it (rc.52, Portugal link). */
export interface PreviewRefusal {
  limit: "entries" | "unpaged-bytes" | "entry-bytes" | "pages";
  max: number;
  bytes?: number;
  pages?: number;
  entity?: string;
}

function tooLarge(details: Record<string, unknown>): OfferPreviewReply {
  logger.warn(
    { operation: "share_offer_preview_too_large", ...details },
    "An offer preview was refused as too large"
  );
  return TOO_LARGE;
}

/**
 * One page of a paged preview (link 2026-11-28: a camper trip with long lines did not fit one
 * reply). The pages are `entries` messages' chunks. An entry larger than a page travels without
 * its lines when the asker compares without them (`omitLines`, rc.52: one road trip's legs were
 * over a megabyte); an entry still larger than a page, or a trip that needs more pages than the
 * dry run's memory budget (`MAX_OFFER_PREVIEW_PAGES` × a page), is still too large.
 */
export function previewPage(
  entries: readonly WireEntry[],
  page: number,
  omitLines = false
): OfferPreviewReply | { refused: PreviewRefusal } {
  const omitted = new Set<string>();
  const fitted = entries.map((e) => {
    if (!omitLines || wireBytes(e) <= ENTRIES_BYTES) return e;
    omitted.add(entryId(e));
    return withoutLines(e);
  });
  const oversize = fitted.find((e) => wireBytes(e) > ENTRIES_BYTES);
  if (oversize)
    return {
      refused: {
        limit: "entry-bytes",
        bytes: wireBytes(oversize),
        max: ENTRIES_BYTES,
        entity: oversize.entity,
      },
    };
  // One order for every page request: the adapters' reads carry none of their own.
  const sorted = [...fitted].sort((x, y) => entryId(x).localeCompare(entryId(y)));
  const pages = chunkEntries(sorted);
  // Binds every page to one state of the trip: an edit between two requests changes it.
  const revision = createHash("sha256").update(JSON.stringify(sorted)).digest("hex");
  if (pages.length > MAX_OFFER_PREVIEW_PAGES)
    return { refused: { limit: "pages", pages: pages.length, max: MAX_OFFER_PREVIEW_PAGES } };
  if (pages.length === 0 && page === 0)
    return {
      kind: "offer-preview-reply",
      status: "ok",
      entries: [],
      next: null,
      total: 0,
      revision,
    };
  const chunk = pages[page];
  if (!chunk) return NOT_OFFERED;
  const linesOmitted = chunk
    .filter((e) => omitted.has(entryId(e)))
    .map((e) => ({ entity: e.entity, shareKey: e.shareKey }));
  return {
    kind: "offer-preview-reply",
    status: "ok",
    entries: chunk,
    next: page + 1 < pages.length ? page + 1 : null,
    total: entries.length,
    revision,
    ...(linesOmitted.length > 0 ? { linesOmitted } : {}),
  };
}

/** What the home offered: its entries, and the ones it sent without their lines. */
interface Offered {
  entries: WireEntry[];
  linesOmitted: Set<string>;
}

/** Spoke: the offered entries from the home, or a refusal the person can read. */
async function fetchOffered(userId: string, row: OpenOffer): Promise<Offered> {
  const origin = row.remote.origin;
  await requireAdmitted(userId, origin);
  if (!(await peerSupports(origin, "offer-preview").catch(() => false)))
    throw remoteShareError(
      "SHARE_REMOTE_PEER_OUTDATED",
      409,
      "That server needs an update",
      { userId, origin },
      { origin }
    );
  if (!(await peerSupports(origin, "offer-preview-paged").catch(() => false)))
    return {
      entries: okEntries(userId, origin, await askPreview(userId, row)).entries as WireEntry[],
      linesOmitted: new Set(),
    };
  const omitLines = await peerSupports(origin, "offer-preview-lines-omitted").catch(() => false);
  // The trip may change between two pages; a second pass sees it settled, a third is not tried.
  return (
    (await fetchAllPages(userId, row, omitLines)) ??
    (await fetchAllPages(userId, row, omitLines)) ??
    refuseChanged(userId, origin)
  );
}

/** Every page of a paged preview; null when the pages do not add up to one picture of the trip. */
async function fetchAllPages(
  userId: string,
  row: OpenOffer,
  omitLines: boolean
): Promise<Offered | null> {
  const origin = row.remote.origin;
  const linesOmitted = new Set<string>();
  const entries = await collectPages(
    async (page) => {
      const reply = okEntries(userId, origin, await askPreview(userId, row, page, omitLines));
      for (const e of reply.linesOmitted ?? []) linesOmitted.add(entryId(e));
      return reply;
    },
    () => unreachable(userId, origin, "protocol")
  );
  return entries ? { entries: entries as WireEntry[], linesOmitted } : null;
}

/**
 * The pages of a paged preview, read until the last one, held to the protocol: every reply names
 * its `next` and the `total`, the total never moves, a page always moves forward (so the page
 * count stays within `MAX_OFFER_PREVIEW_PAGES`, which the schema bounds `next` to), and no more
 * than `MAX_ENTRIES_PER_TRIP` entries are ever held — a peer cannot grow the dry run past its cap.
 * Each page is bounded in bytes by the reply budget of `OFFER_PREVIEW_TRANSPORT`. Null when the
 * total changed between two pages (the trip moved); the protocol error for anything else.
 */
export async function collectPages(
  ask: (page: number) => Promise<OkReply>,
  protocolError: () => Error
): Promise<unknown[] | null> {
  const entries: unknown[] = [];
  let page: number | null = 0;
  let total: number | undefined;
  let pages = 0;
  const seen = new Set<string>();
  let revision: string | undefined;
  while (page !== null) {
    pages += 1;
    if (pages > MAX_OFFER_PREVIEW_PAGES) throw protocolError();
    const reply = await ask(page);
    if (reply.total === undefined || reply.next === undefined || reply.revision === undefined)
      throw protocolError();
    if (revision !== undefined && reply.revision !== revision) return null;
    revision = reply.revision;
    entries.push(...reply.entries);
    if (entries.length > MAX_ENTRIES_PER_TRIP) throw protocolError();
    if (total !== undefined && reply.total !== total) return null;
    if (entries.length > reply.total) throw protocolError();
    total = reply.total;
    // The same entry on two pages: the trip moved between them, read it again.
    for (const e of reply.entries) {
      const id = entryId(e as { entity: string; shareKey: string });
      if (seen.has(id)) return null;
      seen.add(id);
    }
    // A page that does not move forward would never end: the home is not speaking the protocol.
    if (reply.next !== null && reply.next <= page) throw protocolError();
    page = reply.next;
  }
  return total === entries.length ? entries : null;
}

function refuseChanged(userId: string, origin: string): never {
  throw unreachable(userId, origin, "changed-while-paging");
}

type OkReply = Extract<OfferPreviewReply, { status: "ok" }>;

async function askPreview(userId: string, row: OpenOffer, page?: number, omitLines = false) {
  const origin = row.remote.origin;
  try {
    return offerPreviewReplySchema.parse(
      await exchange(
        origin,
        {
          kind: "offer-preview",
          ...messageHeader(),
          groupRef: row.group.federatedRef as string,
          from: row.remote.localChannel,
          to: row.remote.channel,
          ...(page === undefined ? {} : { page }),
          ...(omitLines ? { omitLines: true as const } : {}),
        },
        OFFER_PREVIEW_TRANSPORT
      )
    );
  } catch (error) {
    const kind = kindOf(error);
    throw kind === LOCAL_ERROR ? error : unreachable(userId, origin, kind);
  }
}

/** An answer's entries, or the refusal the person can read. */
function okEntries(userId: string, origin: string, reply: OfferPreviewReply): OkReply {
  if (reply.status === "notOffered")
    throw remoteShareError("SHARE_REMOTE_OFFER_NOT_FOUND", 404, "No such open offer", { userId });
  if (reply.status === "tooLarge")
    throw remoteShareError(
      "SHARE_REMOTE_LINK_TOO_LARGE",
      409,
      "The offered trip has too many entries to compare",
      { userId, origin },
      { origin }
    );
  return reply;
}

const asDay = (v: unknown): Date | null => {
  if (v instanceof Date) return v;
  if (typeof v === "string" && v !== "") {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
};

/** The offered trip as the dry run names it (the offer's id stands in for a trip id). */
export function offeredTrip(row: OpenOffer): LinkTripView {
  const trip = storedOfferSchema.parse(row.offer).trip;
  return tripView({
    id: row.id,
    name: typeof trip.name === "string" ? trip.name : "",
    startDay: asDay(trip.startDay),
    endDay: asDay(trip.endDay),
  });
}

/** The caller's own trip, outside every share group. */
async function ownUnsharedTrip(c: DbTransaction, userId: string, tripId: string) {
  const trip = await c.trip.findFirst({ where: { id: tripId, userId } });
  if (!trip)
    throw remoteShareError("SHARE_REMOTE_TRIP_NOT_FOUND", 404, "Trip not found", { userId });
  if (trip.shareGroupId)
    throw remoteShareError(
      "SHARE_REMOTE_LINK_TRIP_SHARED",
      409,
      "That trip is already shared; leave its group first",
      { userId }
    );
  return trip;
}

/** The caller's trips that may be the offered one: same period, same name, or overlapping. */
export async function offerLinkCandidates(
  userId: string,
  id: string
): Promise<Extract<LinkCandidates, { access: "full" }>> {
  await requireTripFederation(userId);
  const row = await openOffer(userId, id);
  const trips = await prisma.trip.findMany({
    where: { userId, shareGroupId: null },
    select: { id: true, name: true, startDay: true, endDay: true },
  });
  // The caller's own trips: listed in full.
  const candidates = rankCandidates(offeredTrip(row), trips.map(tripView));
  return { access: "full", candidates };
}

async function planOffer(tx: DbTransaction, userId: string, tripId: string, offered: Offered) {
  const trip = await ownUnsharedTrip(tx, userId, tripId);
  const here = await tripRows(tx, userId, trip.id);
  const there: LinkRow[] = await fromWireEntries(tx, offered.entries);
  return { trip, here, there, plan: withoutOmittedLines(planLink(here, there), offered) };
}

/**
 * A pair whose offered entry came without its lines compares no line: the missing line is not a
 * difference, and "theirs" can never write it over the line here (rc.52).
 */
export function withoutOmittedLines(plan: LinkPlan, offered: Pick<Offered, "linesOmitted">) {
  if (offered.linesOmitted.size === 0) return plan;
  return {
    ...plan,
    pairs: plan.pairs.map((p) => {
      if (!offered.linesOmitted.has(`${p.entity}:${p.there.shareKey}`)) return p;
      const { conflicts, there } = compareWithoutLines(
        p.entity,
        p.conflicts,
        p.here.facts,
        p.there.facts
      );
      return { ...p, conflicts, there: { ...p.there, facts: there } };
    }),
  };
}

/**
 * The dry run against the offered entries; nothing is written on either server. Before the
 * consent between the two is accepted nothing is read from the home and nothing compared — the
 * answer is `awaitingConsent`, as for a local link.
 */
export async function previewOfferLink(
  userId: string,
  id: string,
  tripId: string
): Promise<LinkPreviewAnswer> {
  await requireTripFederation(userId);
  const row = await openOffer(userId, id);
  const consenting = await acceptedParties(prisma, { kind: "user", id: userId }, [
    { kind: "remote", id: row.remoteId },
  ]);
  if (consenting.size === 0) return AWAITING_CONSENT;
  const wire = await fetchOffered(userId, row);
  return prisma.$transaction(async (tx) => {
    const { trip, here, there, plan } = await planOffer(tx, userId, tripId, wire);
    // Read only: ports linking would add are named, not made (sharing UAT 2, security review).
    const newPorts = await unknownCarriedPorts(
      tx,
      wire.entries.map((e) => e.facts)
    );
    return {
      access: "full" as const,
      ...describePlan(plan, tripView(trip), offeredTrip(row), here, there),
      ...(newPorts.length > 0 ? { newPorts } : {}),
    };
  });
}

interface Keyed {
  pairs: LinkPair[];
  /** What each keyed entry held before (a stale key, usually none), for the undo. */
  previousKeys: Map<string, string | null>;
  skipped: number;
  alreadyLinked: number;
  onlyHere: number;
  onlyThere: number;
  /** The caller's own one-sided entries they ticked: spread to the home once it answered. */
  ownTicked?: LinkRow[];
}

/** Give each matched entry here the home's key; false for a key this account holds elsewhere. */
async function keyHere(tx: DbTransaction, userId: string, pair: LinkPair): Promise<boolean> {
  const key = pair.there.shareKey as string;
  const taken = await findByUserKey(tx, SHARE_TYPES[pair.entity].delegate, userId, key);
  if (taken && taken.id !== pair.here.id) return false;
  await ADAPTERS[pair.entity].setKey(tx, pair.here.id, key);
  pair.here.shareKey = key;
  return true;
}

async function linkStructure(
  userId: string,
  row: OpenOffer,
  tripId: string,
  wire: Offered,
  add: readonly string[] | undefined
): Promise<Keyed> {
  return prisma.$transaction(async (tx) => {
    // Held and read again, as an accept holds it: a second link or accept finds the offer taken.
    await tx.$queryRaw`SELECT 1 FROM trip_share_remote_members WHERE id = ${row.id} FOR UPDATE`;
    const still = await tx.tripShareRemoteMember.findFirst({
      where: { id: row.id, state: row.state, offer: { not: Prisma.DbNull } },
    });
    if (!still)
      throw remoteShareError("SHARE_REMOTE_OFFER_NOT_FOUND", 404, "No such open offer", {
        userId,
      });
    // The person links: the code-less ports the offer names and this catalogue lacks are added.
    await ensureWirePorts(
      tx,
      wire.entries.map((e) => e.facts),
      row.remote.origin
    );
    const { trip, plan } = await planOffer(tx, userId, tripId, wire);
    const out: Keyed = {
      pairs: [],
      previousKeys: new Map(),
      skipped: 0,
      alreadyLinked: 0,
      onlyHere: plan.onlyHere.length,
      onlyThere: plan.onlyThere.length,
    };
    for (const pair of plan.pairs) {
      const previous = pair.here.shareKey;
      if (pair.linked) out.alreadyLinked += 1;
      if (await keyHere(tx, userId, pair)) {
        out.pairs.push(pair);
        out.previousKeys.set(pair.here.id, previous);
      } else out.skipped += 1;
    }
    // Taking the trip says yes to the people the offer showed on it, as an accept does (F-S4e).
    await acceptOfferedRoster(
      tx,
      row.groupId,
      userId,
      storedOfferSchema.parse(row.offer).roster.map((r) => r.ref)
    );
    await tx.trip.update({ where: { id: trip.id }, data: { shareGroupId: row.groupId } });
    // Ticked entries only the home holds are NOT skipped: the home's entries then create them here
    // with its keys. Everything else only the home holds stays out (owner, 2026-11-28).
    const ticked = tickedRows(plan, add, userId, null);
    const takeKeys = new Set(
      ticked
        .filter((t) => t.owner === null)
        .flatMap((t) => (t.row.row.shareKey ? [t.row.row.shareKey] : []))
    );
    const skip = plan.onlyThere.flatMap((r) =>
      r.row.shareKey && !takeKeys.has(r.row.shareKey) ? [r.row.shareKey] : []
    );
    const added: AddedEntry[] = ticked
      .filter((t) => t.owner === null && t.row.row.shareKey)
      .map((t) => ({
        entity: t.row.entity,
        key: t.row.row.shareKey as string,
        ownerId: `remote:${row.remoteId}`,
      }));
    out.ownTicked = ticked.filter((t) => t.owner === userId).map((t) => t.row);
    await tx.tripShareRemoteMember.update({
      where: { id: row.id },
      data: {
        state: "active",
        stateReason: null,
        stateSince: new Date(),
        offer: {
          linked: { tripId: trip.id, skip, ...(added.length > 0 ? { added } : {}) },
        } satisfies LinkedState as Prisma.InputJsonValue,
      },
    });
    await tx.shareNotice.create({
      data: {
        userId,
        groupId: row.groupId,
        remoteActorId: row.remoteId,
        kind: "shared",
        entityType: "trip",
        entityKey: trip.id,
        after: {
          tripName: trip.name,
          tripCreated: false,
          created: { ...emptyCounts() },
          linked: { matched: out.pairs.length, decision: null },
          remoteActor: { displayName: row.remote.displayName, origin: row.remote.origin },
        },
      },
    });
    return out;
  });
}

/** The answer did not arrive: keys, group and membership go back to the waiting offer. */
async function undoLink(userId: string, row: OpenOffer, tripId: string, keyed: Keyed) {
  await prisma.$transaction(async (tx) => {
    for (const pair of keyed.pairs)
      await ADAPTERS[pair.entity].setKey(
        tx,
        pair.here.id,
        keyed.previousKeys.get(pair.here.id) ?? null
      );
    await tx.trip.update({ where: { id: tripId }, data: { shareGroupId: null } });
    await tx.shareNotice.deleteMany({ where: { userId, entityType: "trip", entityKey: tripId } });
    await tx.tripShareRemoteMember.update({
      where: { id: row.id },
      data: {
        state: row.state,
        stateReason: row.stateReason,
        stateSince: new Date(),
        offer: row.offer as Prisma.InputJsonValue,
      },
    });
  });
}

/**
 * After the answer: the decision on the facts. The sharer is NOT put on the trip as a
 * companion: the trip already existed, and its companions are the owner's own choice
 * (rc46 UAT); the trip's people section offers "Ist das …?" instead.
 */
async function settleAfterAnswer(
  userId: string,
  row: OpenOffer,
  tripId: string,
  pairs: LinkPair[],
  decision: LinkDecision,
  choices: LinkChoices | undefined
): Promise<number> {
  return prisma.$transaction(
    async (tx) => {
      let settled = 0;
      // The home holds its own values and spreads them; only the caller's travel from here.
      for (const pair of pairs)
        if (
          await settlePair(tx, userId, row.groupId, pair, decision, choices, {
            spreadTheirs: false,
          })
        )
          settled += 1;
      await restatusTrips([tripId], tx);
      return settled;
    },
    { timeout: SHARE_TX_TIMEOUT_MS }
  );
}

/**
 * After the answer: the caller's own ticked one-sided entries get a key and go to the home as new
 * entries, and the membership remembers them for the undo (owner, 2026-11-28).
 */
async function addOwnTicked(userId: string, row: OpenOffer, rows: LinkRow[]): Promise<number> {
  if (rows.length === 0) return 0;
  return prisma.$transaction(
    async (tx) => {
      const added: AddedEntry[] = [];
      for (const r of rows) added.push(await addOneSided(tx, userId, row.groupId, r));
      const member = await tx.tripShareRemoteMember.findUnique({
        where: { id: row.id },
        select: { offer: true },
      });
      const state = linkedStateSchema.safeParse(member?.offer);
      if (state.success)
        await tx.tripShareRemoteMember.update({
          where: { id: row.id },
          data: {
            offer: {
              linked: {
                ...state.data.linked,
                added: [...(state.data.linked.added ?? []), ...added],
              },
            } as Prisma.InputJsonValue,
          },
        });
      return added.length;
    },
    { timeout: SHARE_TX_TIMEOUT_MS }
  );
}

/** Link the offered trip with the caller's own trip; see the file comment. */
export async function linkOffer(
  userId: string,
  id: string,
  tripId: string,
  decision: LinkDecision,
  choices?: LinkChoices,
  add?: readonly string[]
): Promise<LinkResult> {
  await requireTripFederation(userId);
  const row = await openOffer(userId, id);
  if (row.state === "suspended") {
    await requireAdmitted(userId, row.remote.origin);
    await reacceptAfterRestore(prisma, userId, row.remoteId);
  }
  const consenting = await acceptedParties(prisma, { kind: "user", id: userId }, [
    { kind: "remote", id: row.remoteId },
  ]);
  if (consenting.size === 0)
    throw remoteShareError(
      "SHARE_REMOTE_CONSENT_MISSING",
      409,
      "No accepted consent with that person",
      { userId, origin: row.remote.origin },
      { origin: row.remote.origin }
    );
  const wire = await fetchOffered(userId, row);
  const keyed = await linkStructure(userId, row, tripId, wire, add);
  try {
    await answerTo(row, "accept");
  } catch (error) {
    await undoLink(userId, row, tripId, keyed);
    throw refusedThere(userId, row.remote.origin, error);
  }
  // The other server has the answer: the link stands. A failure from here on is reported with the
  // result (`settleFailed`) so the person sees it, instead of an error for a link that happened.
  let settled = 0;
  let settleFailed = false;
  try {
    settled = await settleAfterAnswer(userId, row, tripId, keyed.pairs, decision, choices);
  } catch (error) {
    settleFailed = true;
    logger.error(
      { operation: "share_link_settle_failed", userId, origin: row.remote.origin, error },
      "Linked an offer, but settling the differing facts failed"
    );
  }
  let added = 0;
  try {
    added = await addOwnTicked(userId, row, keyed.ownTicked ?? []);
  } catch (error) {
    settleFailed = true;
    logger.error(
      { operation: "share_link_add_failed", userId, origin: row.remote.origin, error },
      "Linked an offer, but adding the ticked entries failed"
    );
  }
  return {
    settleFailed,
    added,
    groupId: row.groupId,
    linked: keyed.pairs.length,
    alreadyLinked: keyed.alreadyLinked,
    skipped: keyed.skipped,
    settled,
    onlyHere: keyed.onlyHere,
    onlyThere: keyed.onlyThere,
  };
}
