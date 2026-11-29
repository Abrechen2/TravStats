/**
 * HTTP byte ranges for the photo/video proxies (owner, 2026-11-29): Safari on an iPad plays a
 * video only from a server that answers `Range` with 206 — it asks `bytes=0-1` first and gives up
 * on a plain 200.
 *
 * The range is FORWARDED to the photo source (Immich and PhotoPrism serve originals by range), so
 * a seek to minute 40 costs the source the bytes asked for, not everything before them. Reading
 * the stream from its start and discarding up to the range would let one request make this
 * server pull gigabytes from the source (security review, MEDIUM). Only when the source ignores
 * the range (answers 200) is a range cut locally, and then only from the first
 * `LOCAL_SLICE_START_CAP` bytes; anything later is answered whole.
 *
 * One range per request (a multi-range ask is answered whole, as RFC 9110 allows), and never more
 * than `MAX_RANGE_BYTES` in one answer: an open-ended `bytes=0-` of a large video comes back as its
 * first slice, and the player asks for the next.
 */
import type { UpstreamRange } from "../photoSource/types";

export const MAX_RANGE_BYTES = 8 * 1024 * 1024;
/** A source that ignored the range is sliced locally only while the range starts this early. */
export const LOCAL_SLICE_START_CAP = 8 * 1024 * 1024;

export type ByteRange = { start: number; end: number };

/** What the client asked, before the total is known: `a-b`, `a-` or the last `n` bytes. */
export type RangeAsk =
  { kind: "from"; start: number; end: number | null } | { kind: "suffix"; length: number };

const RANGE = /^bytes=(\d*)-(\d*)$/;

/** A single byte range the client asked for; null when absent or not one we serve. */
export function rangeAsk(header: string | undefined): RangeAsk | "unsatisfiable" | null {
  if (!header) return null;
  const m = RANGE.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  if (m[1] === "") {
    const length = Number(m[2]);
    return length === 0 ? "unsatisfiable" : { kind: "suffix", length };
  }
  const start = Number(m[1]);
  const end = m[2] === "" ? null : Number(m[2]);
  if (end !== null && end < start) return "unsatisfiable";
  return { kind: "from", start, end };
}

/** The bounded `Range` header sent to the source for an ask. */
export function upstreamRangeHeader(ask: RangeAsk): string {
  if (ask.kind === "suffix") return `bytes=-${Math.min(ask.length, MAX_RANGE_BYTES)}`;
  const last = ask.start + MAX_RANGE_BYTES - 1;
  return `bytes=${ask.start}-${ask.end === null ? last : Math.min(ask.end, last)}`;
}

/** `Content-Range: bytes a-b/total` of a 206; null when it is not exactly that. */
export function parseContentRange(
  value: unknown
): { start: number; end: number; total: number } | null {
  if (typeof value !== "string") return null;
  const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(value.trim());
  if (!m) return null;
  const [start, end, total] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return end >= start && end < total ? { start, end, total } : null;
}

/** The total a 416's `Content-Range: bytes * /total` names; null when absent. */
export function unsatisfiedTotal(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const m = /^bytes \*\/(\d+)$/.exec(value.trim());
  return m ? Number(m[1]) : null;
}

/** Whether a source's 206 answers what was asked, within the bound. */
export function answersAsk(
  ask: RangeAsk,
  got: { start: number; end: number; total: number }
): boolean {
  const length = got.end - got.start + 1;
  if (length > MAX_RANGE_BYTES) return false;
  if (ask.kind === "suffix") return got.end === got.total - 1 && length <= ask.length;
  return got.start === ask.start && (ask.end === null || got.end <= ask.end);
}

/** The slice of a body of `total` bytes an ask covers: bounded, or `"unsatisfiable"`. */
export function rangeOf(ask: RangeAsk, total: number): ByteRange | "unsatisfiable" {
  const start = ask.kind === "suffix" ? Math.max(0, total - ask.length) : ask.start;
  const end = ask.kind === "suffix" || ask.end === null ? total - 1 : ask.end;
  if (start >= total) return "unsatisfiable";
  return { start, end: Math.min(end, total - 1, start + MAX_RANGE_BYTES - 1) };
}

/** The bounded slice a header asks of a body of known `size`. */
export function parseByteRange(
  header: string | undefined,
  size: number
): ByteRange | "unsatisfiable" | null {
  const ask = rangeAsk(header);
  if (ask === null || ask === "unsatisfiable") return ask;
  return rangeOf(ask, size);
}

/** The bytes `range` covers, cut from a stream read from its start; the source stops after. */
export async function* sliceStream(
  source: AsyncIterable<Buffer | string | Uint8Array>,
  range: ByteRange
): AsyncGenerator<Buffer> {
  let at = 0;
  for await (const raw of source) {
    const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    const from = Math.max(range.start - at, 0);
    const to = Math.min(range.end + 1 - at, chunk.length);
    if (to > from) yield chunk.subarray(from, to);
    at += chunk.length;
    // Leaving the loop destroys the upstream stream: the rest is never read.
    if (at > range.end) return;
  }
}

/** How a source answered a forwarded range, read from its status and headers (both clients). */
export function upstreamRangeOf(status: number, contentRange: unknown): UpstreamRange | undefined {
  if (status === 416) return { kind: "unsatisfiable", total: unsatisfiedTotal(contentRange) };
  if (status !== 206) return undefined;
  const got = parseContentRange(contentRange);
  return got ? { kind: "partial", ...got } : { kind: "invalid" };
}

/** axios: a 416 is an answer to a forwarded range, not a failure. */
export const rangeStatusOk = (range: string | undefined) => (status: number) =>
  (status >= 200 && status < 300) || (range !== undefined && status === 416);
