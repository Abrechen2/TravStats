/**
 * HTTP byte ranges for the photo/video proxies (owner, 2026-11-29): Safari on an iPad plays a
 * video only from a server that answers `Range` with 206 — it asks `bytes=0-1` first and gives up
 * on a plain 200. One range per request (a multi-range ask is answered whole, as RFC 9110 allows),
 * and never more than `MAX_RANGE_BYTES` in one answer: an open-ended `bytes=0-` of a large video
 * comes back as its first slice, and the player asks for the next.
 */
export const MAX_RANGE_BYTES = 8 * 1024 * 1024;

export type ByteRange = { start: number; end: number };

/**
 * The range a `Range` header asks of a body of `size` bytes: the bounded slice, `"unsatisfiable"`
 * (416), or null when the header is absent, not a single byte range, or unreadable (answer whole).
 */
export function parseByteRange(
  header: string | undefined,
  size: number
): ByteRange | "unsatisfiable" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  let start: number;
  let end: number;
  if (m[1] === "") {
    // A suffix: the last n bytes.
    const n = Number(m[2]);
    if (n === 0) return "unsatisfiable";
    start = Math.max(0, size - n);
    end = size - 1;
  } else {
    start = Number(m[1]);
    end = m[2] === "" ? size - 1 : Number(m[2]);
    if (end < start) return "unsatisfiable";
  }
  if (start >= size) return "unsatisfiable";
  return { start, end: Math.min(end, size - 1, start + MAX_RANGE_BYTES - 1) };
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
