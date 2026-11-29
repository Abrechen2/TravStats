/**
 * The trip-share messages of a resync of a linked trip (rc.52), beside `tripSharePeer.ts` (which
 * carries them in its packet union). Kept apart so that file stays under the size limit.
 */
import { SHARE_ENTITIES } from "../services/sharing/shareTypes";
import { SHARE_DOCUMENT_BASE64_MAX } from "../services/sharing/documents/limits";
import { z } from "./zod";

const uuid = z.string().uuid();
/** A UTC instant with `Z` (ADR 0002 D3), as every trip-share header carries. */
const header = { messageId: uuid, sentAt: z.iso.datetime() };

/**
 * Resync of a linked trip (rc.52): which entries of a group each side holds, by share key, so an
 * entry whose copy is missing on one side is sent again. Not group messages (no seq): a read and
 * a request, answered only for a membership that takes messages and a consent that holds.
 */
export const SHARE_KEYS_PAGE = 500;
export const MAX_SHARE_KEYS_PAGES = 20;
export const MAX_RESEND_KEYS = 200;
const shareKeyRef = z.strictObject({ entity: z.enum(SHARE_ENTITIES), shareKey: uuid });
export type ShareKeyRef = z.infer<typeof shareKeyRef>;

export const shareKeysSchema = z.strictObject({
  kind: z.literal("share-keys"),
  ...header,
  groupRef: uuid,
  /** The asking person's channel (minted by their server), then the other member's. */
  from: uuid,
  to: uuid,
  page: z
    .number()
    .int()
    .min(0)
    .max(MAX_SHARE_KEYS_PAGES - 1),
});
export type ShareKeysRequest = z.infer<typeof shareKeysSchema>;

export const shareKeysReplySchema = z.union([
  z.strictObject({ kind: z.literal("share-keys-reply"), status: z.literal("notMember") }),
  z.strictObject({
    kind: z.literal("share-keys-reply"),
    status: z.literal("ok"),
    keys: z.array(shareKeyRef).max(SHARE_KEYS_PAGE),
    next: z
      .number()
      .int()
      .min(1)
      .max(MAX_SHARE_KEYS_PAGES - 1)
      .nullable(),
    total: z.number().int().min(0),
  }),
]);
export type ShareKeysReply = z.infer<typeof shareKeysReplySchema>;

export const shareResendSchema = z.strictObject({
  kind: z.literal("share-resend"),
  ...header,
  groupRef: uuid,
  from: uuid,
  to: uuid,
  keys: z.array(shareKeyRef).min(1).max(MAX_RESEND_KEYS),
});
export type ShareResendRequest = z.infer<typeof shareResendSchema>;

export const shareResendReplySchema = z.union([
  z.strictObject({ kind: z.literal("share-resend-reply"), status: z.literal("notMember") }),
  z.strictObject({
    kind: z.literal("share-resend-reply"),
    status: z.literal("ok"),
    /** Entries queued to be sent again. */
    queued: z.number().int().min(0),
    /** Asked for, but not sent: not held, or brought in by someone the asker may not receive from. */
    withheld: z.number().int().min(0),
  }),
]);
export type ShareResendReply = z.infer<typeof shareResendReplySchema>;

/**
 * A shared document's bytes (2026-11-29, feature `share-documents`): the receiver asks the server
 * it received the document from, as the pairing it holds there. Answered only for a membership
 * that takes messages, a consent that holds and a documents switch that is on — and only with the
 * bytes of a document linked under that key on the person's trip in that group.
 */
const SHA256 = z.string().regex(/^[0-9a-f]{64}$/);
export const shareDocGetSchema = z.strictObject({
  kind: z.literal("share-doc-get"),
  ...header,
  groupRef: uuid,
  from: uuid,
  to: uuid,
  shareKey: uuid,
  sha256: SHA256,
});
export type ShareDocGetRequest = z.infer<typeof shareDocGetSchema>;

export const shareDocReplySchema = z.union([
  z.strictObject({
    kind: z.literal("share-doc-reply"),
    status: z.enum(["notMember", "unavailable", "withheld"]),
  }),
  z.strictObject({
    kind: z.literal("share-doc-reply"),
    status: z.literal("ok"),
    sha256: SHA256,
    dataBase64: z.string().min(1).max(SHARE_DOCUMENT_BASE64_MAX),
  }),
]);
export type ShareDocReply = z.infer<typeof shareDocReplySchema>;

/** The resync messages and the document read, for the packet union in `tripSharePeer.ts`. */
export const RESYNC_PACKETS = [shareKeysSchema, shareResendSchema, shareDocGetSchema] as const;
