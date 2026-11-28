import { AppError } from "../../middleware/errorHandler";
import { instantMs } from "./classify";
import { GAP_REASONS, MAX_GAPS, type GapReason } from "./limits";

/**
 * What the phone reports it could not record (TravTrack plan T2): one wire
 * contract on both sides — `{ from, to, reason }`, ISO instants with an offset
 * like every point's `t`. A gap never names a privacy zone: a zone must not be
 * visible as a hole in the history.
 *
 * A gap is clipped against the account's deleted spans before it is stored, so
 * a late upload cannot re-create a gap inside a span the user deleted.
 */

export { GAP_REASONS, MAX_GAPS, type GapReason };

export type Span = { fromMs: number; toMs: number };
export type ParsedGap = Span & { reason: GapReason };

/** Why one gap was refused: a stable code the client maps to its own copy. */
export const GAP_REJECT_CODES = [
  "GAP_INSTANT_INVALID",
  "GAP_RANGE_INVERTED",
  "GAP_REASON_UNKNOWN",
  "GAP_NOT_AN_OBJECT",
] as const;
export type GapRejectCode = (typeof GAP_REJECT_CODES)[number];
export type RejectedGap = { index: number; code: GapRejectCode };

/**
 * Reads every gap on its own. A gap that cannot be read is listed in
 * `rejected` (index in the request + code) and the rest are kept: refusing the
 * whole upload for one bad gap made the phone retry the same batch forever and
 * block every later one (head-of-line), so a trip's points went missing.
 * Only an oversized list is still refused as a whole (an envelope fault).
 */
export function parseGaps(raw: readonly unknown[]): {
  valid: ParsedGap[];
  rejected: RejectedGap[];
} {
  if (raw.length > MAX_GAPS)
    throw new AppError(`At most ${MAX_GAPS} gaps`, 400, "VALIDATION_FAILED");
  const valid: ParsedGap[] = [];
  const rejected: RejectedGap[] = [];
  raw.forEach((g, index) => {
    const reject = (code: GapRejectCode) => rejected.push({ index, code });
    if (g === null || typeof g !== "object" || Array.isArray(g)) return reject("GAP_NOT_AN_OBJECT");
    const gap = g as Record<string, unknown>;
    const fromMs = instantMs(gap.from);
    const toMs = instantMs(gap.to);
    if (fromMs === null || toMs === null) return reject("GAP_INSTANT_INVALID");
    if (toMs <= fromMs) return reject("GAP_RANGE_INVERTED");
    if (!(GAP_REASONS as readonly unknown[]).includes(gap.reason))
      return reject("GAP_REASON_UNKNOWN");
    valid.push({ fromMs, toMs, reason: gap.reason as GapReason });
  });
  return { valid, rejected };
}

/** What is left of a span once every deleted range (`toAt` exclusive) is cut out of it. */
export function clipSpan(span: Span, ranges: readonly { fromAt: Date; toAt: Date }[]): Span[] {
  let pieces: Span[] = [span];
  for (const r of ranges) {
    const rf = r.fromAt.getTime();
    const rt = r.toAt.getTime();
    pieces = pieces.flatMap((p) => {
      if (rt <= p.fromMs || rf >= p.toMs) return [p];
      const out: Span[] = [];
      if (rf > p.fromMs) out.push({ fromMs: p.fromMs, toMs: rf });
      if (rt < p.toMs) out.push({ fromMs: rt, toMs: p.toMs });
      return out;
    });
  }
  return pieces.sort((a, b) => a.fromMs - b.fromMs);
}
