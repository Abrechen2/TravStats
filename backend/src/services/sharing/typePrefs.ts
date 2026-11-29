import { prisma, type DbTransaction } from "../../db";
import { AppError } from "../../middleware/errorHandler";
import type { ChangeAuthor } from "./federation/outbound";
import type { ShareEntity } from "./shareTypes";

/**
 * What one account lets travel between itself and one sharing person (owner, 2026-11-29): place
 * visits ("Orte teilen") and documents ("Dokumente teilen"). Both are on until switched off — no
 * row means on, for every connection old and new.
 *
 * A switch is a property of the pair as this server sees it: off on EITHER side of a local pair,
 * or on this side of a pairing with a person on another server, withholds those entries in both
 * directions here — like a type the person never said yes to. The other server applies its own
 * person's switch; a resync counts what a switch held back as withheld.
 */
export type TypeSwitch = "places" | "documents";
export const TYPE_SWITCHES: readonly TypeSwitch[] = ["places", "documents"];

/** The switch a type answers to; a type not listed travels by consent alone. */
export const SWITCH_OF: Readonly<Partial<Record<ShareEntity, TypeSwitch>>> = {
  placeVisit: "places",
  document: "documents",
};

export interface TypePrefs {
  places: boolean;
  documents: boolean;
}
export const ALL_ON: TypePrefs = { places: true, documents: true };

type Client = Pick<DbTransaction, "shareTypePref" | "remoteShareAccount">;

const isOff = (row: TypePrefs | null, sw: TypeSwitch): boolean => !!row && row[sw] === false;

/** Whether `sw` is off between two accounts of this server, by either side. */
export async function localPairOff(
  c: Client,
  a: string,
  b: string,
  sw: TypeSwitch
): Promise<boolean> {
  if (a === b) return false;
  const rows = await c.shareTypePref.findMany({
    where: {
      OR: [
        { userId: a, personUserId: b },
        { userId: b, personUserId: a },
      ],
    },
    select: { places: true, documents: true },
  });
  return rows.some((r) => isOff(r, sw));
}

/** Whether `localUserId` switched `sw` off for a pairing. */
export async function remotePairOff(
  c: Client,
  localUserId: string,
  remoteAccountId: string,
  sw: TypeSwitch
): Promise<boolean> {
  const row = await c.shareTypePref.findUnique({
    where: { userId_remoteAccountId: { userId: localUserId, remoteAccountId } },
    select: { places: true, documents: true },
  });
  return isOff(row, sw);
}

/**
 * Whether an entry of `entity` by `author` may reach the account `toUserId` here. A person on
 * another server is matched to the pairing(s) of `toUserId` that are them (`authorPairings`); a
 * switch off on any of them withholds.
 */
export async function typeAllowed(
  c: Client,
  entity: ShareEntity,
  author: ChangeAuthor,
  toUserId: string
): Promise<boolean> {
  const sw = SWITCH_OF[entity];
  if (!sw) return true;
  if (author.kind === "user") return !(await localPairOff(c, author.id, toUserId, sw));
  for (const id of await authorPairings(c, author, toUserId))
    if (await remotePairOff(c, toUserId, id, sw)) return false;
  return true;
}

/**
 * The pairings of `toUserId` that are this person on another server: the message's pairing when it
 * is theirs; otherwise every pairing at the author's origin, so a switch that is off is never
 * skipped (a person with two people on one server and one switch off loses visits from both).
 */
async function authorPairings(
  c: Client,
  author: Extract<ChangeAuthor, { kind: "remote" }>,
  toUserId: string
): Promise<string[]> {
  if (author.pairingId) {
    const own = await c.remoteShareAccount.findFirst({
      where: { id: author.pairingId, userId: toUserId },
      select: { id: true },
    });
    if (own) return [own.id];
  }
  // A name is no identity (it can be changed to another person's): every pairing there counts.
  const atOrigin = await c.remoteShareAccount.findMany({
    where: { userId: toUserId, origin: author.origin },
    select: { id: true },
  });
  return atOrigin.map((p) => p.id);
}

/** Whether an entry of `entity` held by `fromUserId` may go to the pairing `remoteAccountId`. */
export async function typeAllowedToRemote(
  c: Client,
  entity: ShareEntity,
  fromUserId: string,
  remoteAccountId: string
): Promise<boolean> {
  const sw = SWITCH_OF[entity];
  return !sw || !(await remotePairOff(c, fromUserId, remoteAccountId, sw));
}

/** The caller's switches for one person: a local account or a pairing. */
export async function readTypePrefs(
  c: Client,
  userId: string,
  person: { userId: string } | { remoteAccountId: string }
): Promise<TypePrefs> {
  const row = await c.shareTypePref.findFirst({
    where:
      "userId" in person
        ? { userId, personUserId: person.userId }
        : { userId, remoteAccountId: person.remoteAccountId },
    select: { places: true, documents: true },
  });
  return row ?? ALL_ON;
}

/** Set the caller's switches for one person; the other keys stay. */
export async function writeTypePrefs(
  c: Client,
  userId: string,
  person: { userId: string } | { remoteAccountId: string },
  patch: Partial<TypePrefs>
): Promise<TypePrefs> {
  const current = await readTypePrefs(c, userId, person);
  const next = { ...current, ...patch };
  const where =
    "userId" in person
      ? { userId_personUserId: { userId, personUserId: person.userId } }
      : { userId_remoteAccountId: { userId, remoteAccountId: person.remoteAccountId } };
  await c.shareTypePref.upsert({
    where,
    create: {
      userId,
      ...("userId" in person
        ? { personUserId: person.userId }
        : { remoteAccountId: person.remoteAccountId }),
      ...next,
    },
    update: next,
  });
  return next;
}

/** The person a switch names, checked against the caller: a sharing partner or one of their pairings. */
export type TypePrefPerson =
  { kind: "local"; userId: string } | { kind: "remote"; remoteId: string };

async function personOf(
  c: Pick<DbTransaction, "shareConsent" | "remoteShareAccount">,
  userId: string,
  person: TypePrefPerson
): Promise<{ userId: string } | { remoteAccountId: string }> {
  if (person.kind === "remote") {
    const pairing = await c.remoteShareAccount.findFirst({
      where: { id: person.remoteId, userId },
      select: { id: true },
    });
    if (!pairing) throw new AppError("Person not found", 404, "SHARE_REMOTE_PERSON_NOT_FOUND");
    return { remoteAccountId: pairing.id };
  }
  const pair = await c.shareConsent.findFirst({
    where: {
      OR: [
        { requesterId: userId, targetId: person.userId },
        { requesterId: person.userId, targetId: userId },
      ],
    },
    select: { id: true },
  });
  if (!pair || person.userId === userId)
    throw new AppError("Person not found", 404, "SHARE_MEMBER_NOT_FOUND");
  return { userId: person.userId };
}

/** The caller's switches for one sharing person (404 for anyone else). */
export async function personTypePrefs(userId: string, person: TypePrefPerson): Promise<TypePrefs> {
  return prisma.$transaction(async (tx) =>
    readTypePrefs(tx, userId, await personOf(tx, userId, person))
  );
}

/** Set the caller's switches for one sharing person; returns what holds now. */
export async function setPersonTypePrefs(
  userId: string,
  person: TypePrefPerson,
  patch: Partial<TypePrefs>
): Promise<TypePrefs> {
  return prisma.$transaction(async (tx) =>
    writeTypePrefs(tx, userId, await personOf(tx, userId, person), patch)
  );
}
