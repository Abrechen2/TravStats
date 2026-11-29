import { LAG_BACKOFF_MS, lagSinceLastSliceMs, yieldToRequests } from "../yieldToRequests";

/** RC incident 2026-11-29: background slices back off while the event loop lags. */

const busy = (ms: number) => {
  const until = performance.now() + ms;
  while (performance.now() < until) {
    /* hold the loop */
  }
};

describe("yieldToRequests", () => {
  it("backs off after a slice that lagged the loop, and only pauses briefly otherwise", async () => {
    lagSinceLastSliceMs(); // starts the monitor
    await new Promise((r) => setTimeout(r, 30));
    busy(250);
    await new Promise((r) => setTimeout(r, 30)); // timer phase: the monitor records the stall there
    let started = performance.now();
    expect(await yieldToRequests(0)).toBe(true);
    expect(performance.now() - started).toBeGreaterThanOrEqual(LAG_BACKOFF_MS - 5);

    started = performance.now();
    expect(await yieldToRequests(0)).toBe(false);
    expect(performance.now() - started).toBeLessThan(LAG_BACKOFF_MS);
  });
});
