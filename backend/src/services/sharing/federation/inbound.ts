/**
 * A change arrives from another server (spec 2026-10-20 §4, §5, F5, F6, phase F-S4d):
 * `fact-update`, `entry-create`, `entry-removed`.
 *
 * Each is resolved first to the group by (sending origin, `groupRef`) — a group whose home is
 * that server, or this server's own group with a member there — then to the pairing it names
 * (`from`, `to`), whose member must still receive and whose consent must still be accepted;
 * anything else is `not-member` / `consent` (or `suspended`, for a membership held until its
 * person confirms it again) and writes nothing. A change by someone the person here has not said
 * yes to (F-S4e roster) is taken in order and not applied. The stream's seq is taken before
 * any write, so a message applies wholly or not at all (`streams.ts`).
 *
 * Applied inside the propagation guard (nothing echoes back through the ordinary propagate
 * calls), then spread on explicitly: to the members here the person's consents reach, and from a
 * home on to its other spokes — never back to the server it came from.
 *
 * - **fact-update**: a fact is written only where the copy still holds `before` (F6); one the
 *   copy already holds is settled; one that moved is a conflict — a notice here, and the value
 *   held is named in the answer so the sender's person gets theirs. Nothing is swapped.
 * - **entry-create**: copied through the one copy path, own-entry join included; a key already
 *   held copies nothing (a repeat).
 * - **entry-removed**: a notice only; the copy stays, as locally.
 */
import { typeAllowed } from "../typePrefs";
import type { DbTransaction } from "../../../db";
import logger from "../../../utils/logger";
import { ADAPTERS, type ShareEntity, type SharedRow } from "../adapters";
import { copyInto, joinedMeta } from "../copyInto";
import { DERIVE } from "../deriveCopy";
import { filledHouse, isHouseFact, sameHouse } from "../houseEquivalence";
import { jsonSubset, sameFact } from "../factValues";
import { heldKeys } from "../keyOps";
import { acceptedParties, type MemberTrip } from "../members";
import { supersedeSatisfied } from "../pendingSupersede";
import { asPropagation } from "../propagationGuard";
import {
  noticeMeta,
  recordEntryNotice,
  spreadCreate,
  spreadRemoval,
  spreadUpdate,
} from "../propagate";
import { restatusTrips } from "../../trip/restatusTrips";
import type {
  AckConflict,
  EntryRemovedMessage,
  FactUpdateMessage,
  PropagationMessage,
  TripShareAck,
} from "../../../schemas/tripSharePeer";
import { recordConflict, settleConflicts } from "./conflicts";
import { holdsChanges } from "../pending/mode";
import { consumeRequested, wasRequested } from "./resendRequests";
import {
  cancelPendingCreates,
  holdCreate,
  holdRemoval,
  holdUpdate,
  patchPendingCreate,
} from "../pending/record";
import { heldIdentity, namedReference, nameToWrite, sentIdentity } from "./refIdentity";
import type { ChangeAuthor, Spread } from "./outbound";
import { lockCopy } from "./rowLock";
import { addressed, requireReceiving } from "./peerMember";
import { mayReach } from "./roster";
import { proposeTwin } from "../resyncTwins";
import { rejectWith, serveOnce, takeSeq } from "./streams";
import { recordWithheld } from "./withheld";
import {
  ensureWirePorts,
  fromWireEntries,
  fromWireFacts,
  localKeyOf,
  receivedStatus,
} from "./wire/decode";
import { newPortBudget, type PortBudget } from "../../ports/uncodedPort";
import { wireFactsOf } from "./wire/encode";
import { ENTRY_SHAPES, type WireEntry } from "./wire/shapes";

type RemoteAuthor = Extract<ChangeAuthor, { kind: "remote" }>;

interface Sender {
  groupId: string;
  /** The person here the message is for, and their trip of the group. */
  recipient: MemberTrip;
  /** Who the change is by; null when the home names a roster ref this server does not know. */
  author: RemoteAuthor | null;
  origin: string;
}

async function senderOf(
  tx: DbTransaction,
  origin: string,
  message: PropagationMessage
): Promise<Sender> {
  const { group, pairing, member } = await addressed(tx, origin, message);
  const live = requireReceiving(member);
  const trip = await tx.trip.findFirst({
    where: { userId: pairing.userId, shareGroupId: group.id },
    orderBy: { createdAt: "asc" },
    select: { id: true, userId: true },
  });
  if (!trip) throw rejectWith("not-member");
  const consenting = await acceptedParties(tx, { kind: "user", id: pairing.userId }, [
    { kind: "remote", id: pairing.id },
  ]);
  if (consenting.size === 0) throw rejectWith("consent");
  await takeSeq(tx, group.id, origin, message.seq);
  return {
    groupId: group.id,
    recipient: trip,
    origin,
    author: await authorOf(tx, origin, message, group, pairing, live),
  };
}

/**
 * Who a received change is by. A spoke speaks for its own pairing only: whatever it claims, the
 * author is the sending pairing under its own name. The group's home relays for everyone on the
 * trip (F5) and names the author by their roster ref (F-S4e); the name is then read from the
 * roster the home sent, never from the message. A ref this server does not know names nobody
 * (`null` — the change is not applied); a message without a ref is the home pairing's own word.
 */
async function authorOf(
  tx: DbTransaction,
  origin: string,
  message: PropagationMessage,
  group: { id: string; homeOrigin: string | null },
  pairing: { id: string; displayName: string; origin: string },
  member: { rosterRef: string }
): Promise<RemoteAuthor | null> {
  const own: RemoteAuthor = {
    kind: "remote",
    pairingId: pairing.id,
    displayName: pairing.displayName,
    origin: pairing.origin,
    ref: member.rosterRef,
  };
  if (group.homeOrigin !== origin) return own;
  const ref = message.actor.ref;
  if (!ref || ref === member.rosterRef) return own;
  const entry = await tx.tripShareRosterEntry.findUnique({
    where: { groupId_ref: { groupId: group.id, ref } },
  });
  if (!entry) return null;
  return {
    kind: "remote",
    pairingId: null,
    displayName: entry.displayName,
    origin: entry.origin,
    ref,
    ...(entry.origin !== origin ? { via: origin } : {}),
  };
}

/** A sender whose author is known and may reach the recipient's copy. */
export type Admitted = Sender & { author: RemoteAuthor };

const onward = (s: Admitted): Spread => ({
  groupId: s.groupId,
  author: s.author,
  via: [s.recipient.userId],
  fromOrigin: s.origin,
});

async function ownCopy(tx: DbTransaction, s: Admitted, entity: ShareEntity, shareKey: string) {
  return (await ADAPTERS[entity].copiesOf(tx, shareKey, s.groupId)).find(
    (r) => r.userId === s.recipient.userId && r.tripId === s.recipient.id
  );
}

/** The changes' values on one side, parsed by their codecs and resolved against this catalogue. */
/** The changes' values on one side, parsed by their codecs (`wire`) and resolved here (`local`). */
function rawSide(message: FactUpdateMessage, side: "before" | "after"): Record<string, unknown> {
  const shape = ENTRY_SHAPES[message.entity];
  return Object.fromEntries(
    message.changes.map((ch) => [ch.field, shape[ch.field].wire.parse(ch[side])])
  );
}

async function sideOf(tx: DbTransaction, message: FactUpdateMessage, side: "before" | "after") {
  const wire = rawSide(message, side);
  return { wire, local: await fromWireFacts(tx, message.entity, wire) };
}

async function applyFactUpdate(
  tx: DbTransaction,
  s: Admitted,
  message: FactUpdateMessage
): Promise<AckConflict[]> {
  const { entity, shareKey } = message;
  const adapter = ADAPTERS[entity];
  // A type the recipient switched off for this person ("Orte teilen"): nothing is written.
  if (!(await typeAllowed(tx, entity, s.author, s.recipient.userId))) return [];
  // Their copy is gone (deleted, or moved out): nothing to write, nobody to tell.
  const found = await ownCopy(tx, s, entity, shareKey);
  if (!found) {
    await patchHeldCreate(tx, s, message);
    return [];
  }
  // The rows are held from the check to the write — the entry's own and those its facts live in
  // (port calls, a house): a local save committed in between would otherwise be overwritten
  // without a conflict (F-S4d review). Read again under the lock, so
  // a save that committed before it is what `before` is compared with.
  await lockCopy(tx, entity, found.id);
  const [copy] = await adapter.load(tx, [found.id]);
  if (!copy) return [];
  // A change that brings a code-less port this catalogue lacks: added now, as it is applied.
  if (entity === "cruise") await ensureWirePorts(tx, [rawSide(message, "after")], s.origin);
  const [sent, wanted] = await Promise.all([
    sideOf(tx, message, "before"),
    sideOf(tx, message, "after"),
  ]);
  const before = sent.local;
  const after = wanted.local;
  const apply: string[] = [];
  const settled: string[] = [];
  const conflicts: { field: string; key: string }[] = [];
  /** Facts written as this copy's own value with the gaps filled: their baseline is the copy. */
  const filledKeys: string[] = [];
  const values = { ...after };
  const changed = new Set(message.changes.map((ch) => localKeyOf(entity, ch.field)));
  for (const { field } of message.changes) {
    const key = localKeyOf(entity, field);
    const named = namedReference(entity, key);
    if (named) {
      // Compared by what it names, not by an id two misses share (F-S4d review).
      const held = heldIdentity(copy.facts, named);
      if (held === sentIdentity(after[key], wanted.wire[field])) settled.push(key);
      else if (held === sentIdentity(before[key], sent.wire[field])) {
        apply.push(key);
        const name = nameToWrite(
          named,
          copy.facts,
          after[key],
          sent.wire[field],
          wanted.wire[field]
        );
        // The sender's own change to the name fact, if any, is its own fact and wins.
        if (name.write && !changed.has(named.name)) {
          values[named.name] = name.value;
          apply.push(named.name);
        }
      } else conflicts.push({ field, key });
    } else if (key === "status") {
      // Advisory (rework D4): only whether it is a state no clock can produce crosses; this
      // server derives the rest, so there is nothing to compare.
      values.status = receivedStatus(entity, after.status);
      if (values.status !== receivedStatus(entity, copy.facts.status)) apply.push(key);
    } else if (sameFact(copy.facts[key], after[key])) settled.push(key);
    else if (sameFact(copy.facts[key], before[key])) apply.push(key);
    else if (isHouseFact(entity, key) && sameHouse(copy.facts[key], after[key])) {
      // The same house geocoded twice (rc.52): no conflict; a fact only the sender has is taken.
      const filled = filledHouse(copy.facts[key], after[key]);
      if (sameFact(filled, copy.facts[key])) settled.push(key);
      else {
        values[key] = filled;
        filledKeys.push(key);
        apply.push(key);
      }
    } else if (isHouseFact(entity, key) && sameHouse(copy.facts[key], before[key])) apply.push(key);
    else conflicts.push({ field, key });
  }
  if (await holdsChanges(tx, s.recipient.userId)) {
    await holdFactUpdate(tx, s, { message, copy, values, before, apply, settled, conflicts });
    // Received, not applied: the person here decides, so the sender is told of no conflict.
    return [];
  }
  // Held already, or written now: a conflict an open notice showed on those facts is decided.
  await settleConflicts(tx, s.recipient.userId, s.groupId, shareKey, [...settled, ...apply]);
  if (apply.length > 0) {
    const own = Object.fromEntries(filledKeys.map((k) => [k, copy.facts[k]]));
    await adapter.apply(tx, copy, values, apply, { ...copy.facts, ...before, ...own });
    await DERIVE[entity](tx, copy.id, s.recipient.userId);
    const [applied] = await adapter.load(tx, [copy.id]);
    await restatusTrips([s.recipient.id], tx);
    const noticeId = await recordEntryNotice(tx, {
      recipient: s.recipient,
      groupId: s.groupId,
      author: s.author,
      kind: "updated",
      entity,
      shareKey,
      before: { facts: jsonSubset(copy.facts, apply), zones: copy.zones },
      after: {
        ...noticeMeta(applied, s.recipient, copy.id),
        facts: jsonSubset(applied.facts, apply),
      },
    });
    if (entity === "flight")
      await supersedeSatisfied(tx, copy.id, { noticeId, actorId: `remote:${s.author.origin}` });
    await spreadUpdate(tx, adapter, onward(s), applied, copy.facts);
  }
  if (conflicts.length === 0) return [];
  const keys = conflicts.map((c) => c.key);
  await recordConflict(tx, {
    recipient: s.recipient,
    groupId: s.groupId,
    author: s.author,
    entity,
    copy,
    theirs: after,
    keys,
  });
  const [held] = await wireFactsOf(tx, entity, [copy.facts]);
  return conflicts.map(({ field }) => ({
    field,
    held: (held[field] ?? null) as AckConflict["held"],
  }));
}

/**
 * A change to an entry the recipient holds only as a pending create (rc.52): the create takes the
 * new values, and the change travels on, since the others may hold the entry already.
 */
async function patchHeldCreate(tx: DbTransaction, s: Admitted, message: FactUpdateMessage) {
  const { entity, shareKey } = message;
  if (entity === "cruise") await ensureWirePorts(tx, [rawSide(message, "after")], s.origin);
  const [sent, wanted] = await Promise.all([
    sideOf(tx, message, "before"),
    sideOf(tx, message, "after"),
  ]);
  const keys = Object.keys(wanted.local);
  if (!(await patchPendingCreate(tx, s.recipient, s.groupId, entity, shareKey, wanted.local, keys)))
    return;
  const row: SharedRow = {
    id: `wire:${shareKey}`,
    userId: s.recipient.userId,
    tripId: s.recipient.id,
    shareKey,
    facts: { ...sent.local, ...wanted.local },
    label: "",
    zones: {},
  };
  await spreadUpdate(tx, ADAPTERS[entity], onward(s), row, sent.local);
}

/**
 * A received fact change held for the person's confirmation (owner, 2026-11-28): the facts it
 * would write and those in conflict wait in their item; the change still travels on to the other
 * members here and the other servers, who decide for themselves.
 */
async function holdFactUpdate(
  tx: DbTransaction,
  s: Admitted,
  h: {
    message: FactUpdateMessage;
    copy: SharedRow;
    values: Record<string, unknown>;
    before: Record<string, unknown>;
    apply: string[];
    settled: string[];
    conflicts: { field: string; key: string }[];
  }
): Promise<void> {
  const { entity, shareKey } = h.message;
  const conflictKeys = h.conflicts.map((c) => c.key);
  await settleConflicts(tx, s.recipient.userId, s.groupId, shareKey, h.settled);
  await holdUpdate(tx, {
    recipient: s.recipient,
    groupId: s.groupId,
    author: s.author,
    entity,
    shareKey,
    label: h.copy.label,
    copy: h.copy,
    values: h.values,
    keys: [...h.apply, ...conflictKeys],
    senderBefore: h.before,
    conflicts: conflictKeys,
    settled: h.settled,
  });
  if (h.apply.length === 0) return;
  const sent = Object.fromEntries(h.apply.map((k) => [k, h.values[k]]));
  await spreadUpdate(
    tx,
    ADAPTERS[entity],
    onward(s),
    { ...h.copy, facts: { ...h.copy.facts, ...sent } },
    h.copy.facts
  );
}

/** One entry new to the recipient's trip (also an `entries-up` entry the home never knew, Q5). */
export async function applyEntryCreate(
  tx: DbTransaction,
  s: Admitted,
  entry: WireEntry,
  /** One budget for every entry of one message, so the port cap holds per message. */
  portBudget: PortBudget = newPortBudget(),
  /**
   * Sent again by a resync (`resyncKeys.ts`): a twin held under another key is proposed, not copied.
   * One the recipient's own resync asked for (`resendRequests.ts`) is applied even in confirm
   * mode — they asked. Otherwise the other member started the resync and it is held.
   */
  options: { resend?: boolean } = {}
): Promise<(() => void) | undefined> {
  await ensureWirePorts(tx, [entry.facts], s.origin, portBudget);
  const [{ entity, row }] = await fromWireEntries(tx, [entry]);
  const key = row.shareKey as string;
  // Only a resend this server asked for on the recipient's behalf skips confirm mode — known here,
  // never taken from the wire. Whatever becomes of it, the request is answered: it is consumed once
  // the transaction commits (the returned callback), so a later resend of the same key — after the
  // person removed the entry, say — waits like any other create. A rollback keeps it for the retry.
  const asked =
    options.resend === true &&
    wasRequested(s.origin, s.recipient.userId, s.recipient.id, entity, key);
  const answered = asked
    ? () => consumeRequested(s.origin, s.recipient.userId, s.recipient.id, entity, key)
    : undefined;
  const held = await heldKeys(tx, entity, s.recipient.userId, s.recipient.id, [key]);
  if (held.has(key)) return answered;
  // A type the recipient switched off for this person ("Orte teilen", 2026-11-29): withheld from
  // them — but at a home it still travels on to the others here and the third servers that may
  // receive it, each by their own switch (hub forward, 2026-11-29).
  if (!(await typeAllowed(tx, entity, s.author, s.recipient.userId))) {
    await spreadCreate(tx, ADAPTERS[entity], onward(s), row);
    return answered;
  }
  if (options.resend) {
    // A twin held under another key is proposed, not copied.
    const twin = await proposeTwin(tx, entity, row, s.recipient, s.groupId, s.author);
    if (twin.kind !== "none") return answered;
  }
  // Another member sent it, a resync they triggered included: in confirm mode the missing entry
  // waits as a pending create like any other incoming create.
  // A document always waits: its bytes are fetched only when the person confirms (2026-11-29).
  if (entity === "document" || (!asked && (await holdsChanges(tx, s.recipient.userId)))) {
    await holdCreate(tx, {
      recipient: s.recipient,
      groupId: s.groupId,
      author: s.author,
      entity,
      shareKey: key,
      label: null,
      source: row,
    });
    await spreadCreate(tx, ADAPTERS[entity], onward(s), row);
    return undefined;
  }
  const copy = await copyInto(tx, entity, row, {
    userId: s.recipient.userId,
    tripId: s.recipient.id,
  });
  if (!copy) return answered;
  // Applied directly (asked for, or auto mode): a create of it still waiting is settled by this copy.
  await cancelPendingCreates(tx, s.recipient, s.groupId, entity, key);
  await restatusTrips([s.recipient.id], tx);
  const [loaded] = await ADAPTERS[entity].load(tx, [copy.id]);
  await recordEntryNotice(tx, {
    recipient: s.recipient,
    groupId: s.groupId,
    author: s.author,
    kind: "created",
    entity,
    shareKey: key,
    after: { ...noticeMeta(loaded, s.recipient, copy.id), ...joinedMeta(copy) },
  });
  await spreadCreate(tx, ADAPTERS[entity], onward(s), loaded);
  return answered;
}

async function applyEntryRemoved(tx: DbTransaction, s: Admitted, message: EntryRemovedMessage) {
  const copy = await ownCopy(tx, s, message.entity, message.shareKey);
  if (!copy) {
    // Only pending as a create: a create followed by a delete cancels out; the others may hold it.
    const [held] = await cancelPendingCreates(
      tx,
      s.recipient,
      s.groupId,
      message.entity,
      message.shareKey
    );
    if (held) await spreadRemoval(tx, ADAPTERS[message.entity], onward(s), held, message.reason);
    return;
  }
  if (await holdsChanges(tx, s.recipient.userId)) {
    await holdRemoval(tx, {
      recipient: s.recipient,
      groupId: s.groupId,
      author: s.author,
      entity: message.entity,
      shareKey: message.shareKey,
      label: copy.label,
      reason: message.reason,
      hasCopy: true,
    });
    await spreadRemoval(tx, ADAPTERS[message.entity], onward(s), copy, message.reason);
    return;
  }
  await recordEntryNotice(tx, {
    recipient: s.recipient,
    groupId: s.groupId,
    author: s.author,
    kind: "deleted",
    entity: message.entity,
    shareKey: message.shareKey,
    after: { ...noticeMeta(copy, s.recipient, copy.id), reason: message.reason },
  });
  await spreadRemoval(tx, ADAPTERS[message.entity], onward(s), copy, message.reason);
}

/**
 * A fact change withheld from the recipient (no yes to its author yet): which facts, by whom, and
 * what the copy held then — so a resync after a yes can tell this difference from an own edit.
 */
async function rememberWithheld(
  tx: DbTransaction,
  s: Sender,
  ref: string,
  message: FactUpdateMessage
): Promise<void> {
  const { entity } = message;
  const found = (await ADAPTERS[entity].copiesOf(tx, message.shareKey, s.groupId)).find(
    (r) => r.userId === s.recipient.userId && r.tripId === s.recipient.id
  );
  if (!found) return;
  // Read under the lock a received change takes, so the value kept is the one compared.
  await lockCopy(tx, entity, found.id);
  const [copy] = await ADAPTERS[entity].load(tx, [found.id]);
  if (!copy) return;
  const sent = await sideOf(tx, message, "before");
  // Only a provable transition is kept (review 1): the copy still held the change's `before`.
  // Had it moved (an own edit), the change would have been a conflict, and so is the difference
  // a later resync finds.
  const keys = message.changes.flatMap(({ field }) => {
    const key = localKeyOf(entity, field);
    const named = namedReference(entity, key);
    const met = named
      ? heldIdentity(copy.facts, named) === sentIdentity(sent.local[key], sent.wire[field])
      : sameFact(copy.facts[key], sent.local[key]);
    if (!met) return [];
    return named ? [key, named.name] : [key];
  });
  if (keys.length === 0) return;
  await recordWithheld(tx, {
    groupId: s.groupId,
    userId: s.recipient.userId,
    shareKey: message.shareKey,
    ref,
    keys,
    held: copy.facts,
  });
}

/** Serve one propagation message from `origin`. */
export function servePropagation(
  origin: string,
  message: PropagationMessage
): Promise<TripShareAck> {
  return serveOnce(origin, message, async (tx) => {
    const sender = await senderOf(tx, origin, message);
    // A newcomer's change reaches the person here only after their yes (F-S4e roster). Not
    // taken is not refused: the home did nothing wrong, and the stream goes on.
    const { author } = sender;
    if (!author || !(await mayReach(tx, sender.groupId, sender.recipient.userId, author))) {
      // Remembered, so a resync after the person's yes can write exactly this (Q4).
      if (author?.ref && message.kind === "fact-update")
        await rememberWithheld(tx, sender, author.ref, message);
      logger.info(
        { operation: "trip_share_change_withheld", kind: message.kind, origin },
        "A change by someone the recipient has not said yes to was not applied"
      );
      return undefined;
    }
    const s: Admitted = { ...sender, author };
    return asPropagation(async () => {
      switch (message.kind) {
        case "fact-update": {
          const conflicts = await applyFactUpdate(tx, s, message);
          return conflicts.length > 0 ? { ack: { conflicts } } : undefined;
        }
        case "entry-create": {
          const answered = await applyEntryCreate(tx, s, message.entry as WireEntry, undefined, {
            resend: message.resend === true,
          });
          return answered ? { after: answered } : undefined;
        }
        case "entry-removed":
          await applyEntryRemoved(tx, s, message);
          return undefined;
      }
    });
  });
}
