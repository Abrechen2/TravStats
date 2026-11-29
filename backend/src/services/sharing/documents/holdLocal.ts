import type { DbTransaction } from "../../../db";
import { ADAPTERS } from "../adapters";
import { heldKeys, keyedIdsOnTrip } from "../keyOps";
import type { MemberTrip } from "../members";
import { holdCreate } from "../pending/record";

/**
 * Sharing a trip with someone here (2026-11-29): its documents are not copied with the rest but
 * wait as pending creates in the recipient's item — the file becomes theirs when they confirm it.
 * Returns how many now wait.
 */
export async function holdMissingDocuments(
  tx: DbTransaction,
  ownerId: string,
  ownerTripId: string,
  groupId: string,
  recipient: MemberTrip
): Promise<number> {
  const ids = await keyedIdsOnTrip(tx, "document", ownerId, ownerTripId);
  const sources = (await ADAPTERS.document.load(tx, ids)).filter((s) => s.shareKey && !s.excluded);
  const have = await heldKeys(
    tx,
    "document",
    recipient.userId,
    recipient.id,
    sources.map((s) => s.shareKey as string)
  );
  let held = 0;
  for (const source of sources) {
    if (have.has(source.shareKey as string)) continue;
    await holdCreate(tx, {
      recipient,
      groupId,
      author: { kind: "user", id: ownerId },
      entity: "document",
      shareKey: source.shareKey as string,
      label: source.label,
      source,
    });
    held += 1;
  }
  return held;
}
