import fsp from "fs/promises";

import { prisma } from "../../../db";
import logger from "../../../utils/logger";
import { documentPath } from "../../documents/documentStore";
import type { ShareDocGetRequest, ShareDocReply } from "../../../schemas/tripSharePeerResync";
import { documentLinkInGroup } from "../adapters/document";
import { answerable } from "../federation/resyncKeys";
import { typeAllowedToRemote } from "../typePrefs";
import { SHARE_DOCUMENT_MAX_BYTES } from "./limits";

const reply = (status: "notMember" | "unavailable" | "withheld"): ShareDocReply => ({
  kind: "share-doc-reply",
  status,
});

/**
 * Serve a shared document's bytes to a person on another server (2026-11-29). Bound to the
 * group, the pairing that asks and the document's key: answered only for a membership that takes
 * messages with a consent that holds (`answerable`, the resync's gate), with the documents switch
 * of the person here on, and only with a document that person filed themselves under that key on
 * a trip of that group (never another member's, never a received copy) whose content is the hash
 * asked for. The file is read from the store by its stored name only.
 */
export async function serveShareDocGet(
  origin: string,
  body: ShareDocGetRequest
): Promise<ShareDocReply> {
  const found = await prisma.$transaction(async (tx) => {
    const at = await answerable(tx, origin, body);
    if (!at) return null;
    if (!(await typeAllowedToRemote(tx, "document", at.pairing.userId, at.pairing.id)))
      return "withheld" as const;
    // Only the pairing's own person's link, and only a document they shared themselves: never
    // another member's copy (their consent is not this pairing's), never a received copy served
    // onward, never an expense receipt.
    const own = await tx.documentLink.findFirst({
      where: {
        shareKey: body.shareKey,
        userId: at.pairing.userId,
        tripExpenseId: null,
        provenance: { not: "shared" },
        document: { userId: at.pairing.userId, source: { not: "shared" } },
        ...documentLinkInGroup(at.group.id),
      },
      include: { document: { select: { storedName: true, sha256: true, sizeBytes: true } } },
    });
    return own?.document ?? "unavailable";
  });
  if (found === null) return reply("notMember");
  if (typeof found === "string") return reply(found);
  if (found.sha256 !== body.sha256 || found.sizeBytes > SHARE_DOCUMENT_MAX_BYTES)
    return reply("unavailable");
  let bytes: Buffer;
  try {
    bytes = await fsp.readFile(documentPath(found.storedName));
  } catch {
    return reply("unavailable");
  }
  if (bytes.length > SHARE_DOCUMENT_MAX_BYTES) return reply("unavailable");
  logger.info(
    { operation: "share_document_served", origin, sizeBytes: bytes.length },
    "A shared document was sent to a member on another server"
  );
  return {
    kind: "share-doc-reply",
    status: "ok",
    sha256: found.sha256,
    dataBase64: bytes.toString("base64"),
  };
}
