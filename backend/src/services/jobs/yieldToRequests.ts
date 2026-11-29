import { monitorEventLoopDelay } from "perf_hooks";

/**
 * Background work hands the event loop back between slices (RC incident 2026-11-29: the upfront
 * time-at-places backfill of one account kept Node busy for 21 minutes and requests took 12–62 s).
 * A job calls `yieldToRequests()` after each bounded slice: it always waits a short pause, so
 * queued HTTP requests and their database round trips get their turn, and when the loop has been
 * lagging since the last call it waits longer, so the job backs off while the server is busy.
 */

/** The pause between two slices of background work. */
export const SLICE_PAUSE_MS = 50;
/** Event-loop lag above this since the previous slice means the server is busy: back off. */
export const LAG_LIMIT_MS = 100;
/** The pause instead of `SLICE_PAUSE_MS` while the loop lags. */
export const LAG_BACKOFF_MS = 250;
const RESOLUTION_MS = 10;

type LoopHistogram = ReturnType<typeof monitorEventLoopDelay>;
let histogram: LoopHistogram | null = null;
let pauseOverride: number | null = null;

function monitor(): LoopHistogram {
  if (!histogram) {
    histogram = monitorEventLoopDelay({ resolution: RESOLUTION_MS });
    histogram.enable();
  }
  return histogram;
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    // A pause of 0 still goes through the timer phase: pending I/O callbacks run first.
    setTimeout(resolve, ms);
  });

/** The worst event-loop delay since the last call, in ms. */
export function lagSinceLastSliceMs(): number {
  const h = monitor();
  const lag = h.count > 0 ? h.max / 1e6 : 0;
  h.reset();
  return lag;
}

/** Waits between two slices; resolves `true` when it backed off because the loop lagged. */
export async function yieldToRequests(pauseMs = pauseOverride ?? SLICE_PAUSE_MS): Promise<boolean> {
  const lagging = lagSinceLastSliceMs() > LAG_LIMIT_MS;
  await sleep(lagging ? Math.max(pauseMs, LAG_BACKOFF_MS) : pauseMs);
  return lagging;
}

/** Test seam: a shorter pause (null restores the default). The lag back-off stays. */
export function setSlicePauseForTests(ms: number | null): void {
  pauseOverride = ms;
}
