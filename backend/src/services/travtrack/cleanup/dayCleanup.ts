import { privacySafeStretches } from "../../tripRecording/privacySafe";
import type { StoredPoint } from "../../tripRecording/segments";
import { LOW_SCORE, type DaySourceSummary } from "../bestSource/choices";
import { distanceM } from "../classify";
import { privacyCut } from "../privacyCut";
import type { SafeSpan, Span } from "../readSafe";
import { collapsedRead } from "./collapse";
import { smoothSegment } from "./smooth";
import { matchesIn, smoothingChoice } from "./store";

/**
 * The day view's cleanup part (rc46 extras C), additive on the wire: a client
 * that never heard of it draws the day as before.
 *
 * - `smoothing.eligible` — a source the day draws from scores below
 *   `LOW_SCORE` (a sparse or noisy Google import, typically). Only such a
 *   source's stretches are ever smoothed.
 * - `smoothed` — those stretches through the speed-gated median, for drawing
 *   and labelled "geglättet"; null while smoothing is off or nothing is
 *   eligible. `segments` stay the raw read, untouched.
 * - `collapse` / `collapsed` — "clean up" for a day at one place
 *   (forgejo#451, `collapse.ts`): every stay drawn on one spot. Offered
 *   where it would shorten the line by at least `COLLAPSE_MIN_SAVED_M`. While
 *   on, `legs`, `stops` and `smoothed` are built on it too.
 * - `matched` — stretches matched to roads, privacy-cut again on the way out
 *   (a road line may pass a zone the recorded fixes never entered), each with
 *   its id for the undo.
 */

export type DayCleanup = {
  smoothing: {
    eligible: boolean;
    on: boolean;
    /** Where `on` comes from: this day's own choice, or the account's default. */
    from: "day" | "global";
    global: boolean;
    threshold: number;
  };
  smoothed: StoredPoint[][] | null;
  collapse: { eligible: boolean; on: boolean };
  collapsed: StoredPoint[][] | null;
  matched: Array<{
    id: string;
    fromMs: number;
    untilMs: number;
    lines: [number, number][][];
    confidence: number;
    provider: string;
  }>;
};

/** A shorter saving is not worth a button: the day was not jittery. */
export const COLLAPSE_MIN_SAVED_M = 200;

const lengthM = (segments: readonly StoredPoint[][]) =>
  segments.reduce(
    (total, s) =>
      s
        .slice(1)
        .reduce(
          (n, p, i) => n + distanceM({ lat: s[i][1], lon: s[i][2] }, { lat: p[1], lon: p[2] }),
          total
        ),
    0
  );

/** The origins of the day whose score lies below the threshold. */
export function lowSources(sources: Pick<DaySourceSummary, "sources">): Set<string> {
  return new Set(sources.sources.filter((s) => s.score < LOW_SCORE).map((s) => s.source));
}

/**
 * The drawn stretches, smoothed where their source is low-scoring and left
 * exactly as read everywhere else. A new array; the read is not changed.
 */
export function smoothedSegments(
  read: Pick<SafeSpan, "segments" | "rowOf"> & Partial<Pick<SafeSpan, "circles">>,
  low: ReadonlySet<string>
): StoredPoint[][] {
  const circles = read.circles ?? [];
  return read.segments.map((segment) => {
    const origin = segment.length > 0 ? read.rowOf(segment[0])?.origin : undefined;
    const asRead = () => segment.map((p) => [...p] as StoredPoint);
    if (origin === undefined || !low.has(origin)) return asRead();
    const smooth = smoothSegment(segment);
    // A median can land, or draw a step, inside a privacy zone: then the stretch stays as read.
    const safe = privacySafeStretches([smooth], circles);
    return circles.length === 0 || (safe.length === 1 && safe[0].length === smooth.length)
      ? smooth
      : asRead();
  });
}

export async function dayCleanup(
  userId: string,
  window: Span,
  read: SafeSpan,
  sources: Pick<DaySourceSummary, "sources">,
  /** `deriveDay`'s: `read` itself unless the day is cleaned up. */
  cleaned: SafeSpan
): Promise<DayCleanup> {
  const [choice, matches] = await Promise.all([
    smoothingChoice(userId, window),
    matchesIn(userId, window),
  ]);
  const low = lowSources(sources);
  const eligible = low.size > 0;
  const on = choice.span ?? choice.global;
  const cleanedUp = cleaned !== read;
  const collapsible =
    cleanedUp ||
    lengthM(read.segments) - lengthM(collapsedRead(read, [window]).segments) >=
      COLLAPSE_MIN_SAVED_M;
  return {
    smoothing: {
      eligible,
      on,
      from: choice.span === null ? "global" : "day",
      global: choice.global,
      threshold: LOW_SCORE,
    },
    smoothed: on && eligible ? smoothedSegments(cleaned, low) : null,
    collapse: { eligible: collapsible, on: cleanedUp },
    collapsed: cleanedUp ? cleaned.segments.map((s) => s.map((p) => [...p] as StoredPoint)) : null,
    // Fail closed: a match over a deleted span is not drawn, even if a removal missed its row.
    matched: matches
      .filter((m) => !read.deleted.some((d) => d.fromMs < m.untilMs && d.untilMs > m.fromMs))
      .map((m) => ({
        id: m.id,
        fromMs: m.fromMs,
        untilMs: m.untilMs,
        lines: privacyCut(m.lines, read.circles),
        confidence: m.confidence,
        provider: m.provider,
      })),
  };
}
