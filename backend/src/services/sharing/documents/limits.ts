import { DOCUMENT_MAX_BYTES } from "../../documents/documentFormats";

/**
 * The bounds on a shared document's bytes (2026-11-29). A file is at most what an upload may be
 * (each format's own limit applies on top, `checkDocumentFormat`); one confirmation fetches at most
 * `MESSAGE_BYTES`, one account at most `dailyBytes()` a day; and what an account keeps counts
 * against its storage quota (`SHARE_DOCUMENT_QUOTA_MB`, 0 = no quota).
 */
export const SHARE_DOCUMENT_MAX_BYTES = DOCUMENT_MAX_BYTES;
/** Base64 of the largest file, plus room: what a `share-doc-get` reply may carry. */
export const SHARE_DOCUMENT_BASE64_MAX = Math.ceil((SHARE_DOCUMENT_MAX_BYTES * 4) / 3) + 16;
export const MESSAGE_BYTES = 50 * 1024 * 1024;
const DEFAULT_DAILY_MB = 200;

/** One account's daily transfer budget in bytes (`SHARE_DOCUMENT_DAILY_MB`, default 200). */
export function dailyBytes(): number {
  const mb = Number(process.env.SHARE_DOCUMENT_DAILY_MB ?? DEFAULT_DAILY_MB);
  return Math.floor((Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_DAILY_MB) * 1024 * 1024);
}
const DEFAULT_QUOTA_MB = 2048;

/** The storage quota of one account in bytes, or null when switched off. */
export function documentQuotaBytes(): number | null {
  const raw = process.env.SHARE_DOCUMENT_QUOTA_MB;
  const mb = raw === undefined || raw.trim() === "" ? DEFAULT_QUOTA_MB : Number(raw);
  if (!Number.isFinite(mb) || mb < 0) return DEFAULT_QUOTA_MB * 1024 * 1024;
  return mb === 0 ? null : Math.floor(mb * 1024 * 1024);
}
