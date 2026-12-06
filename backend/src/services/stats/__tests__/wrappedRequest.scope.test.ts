import { describe, it, expect, jest } from "@jest/globals";

const loadWrapped = jest.fn<(...args: unknown[]) => Promise<unknown>>();
jest.mock("../wrappedLoad", () => ({ loadWrapped: (...args: unknown[]) => loadWrapped(...args) }));

import { answerWrapped } from "../wrappedRequest";
import { recordedOnlyActive, runRecordedOnly, runUnfiltered } from "../../provenance/recordedOnly";

/**
 * Two requests for the same story share one build, but only when they ask for the same
 * population. Keyed on the purpose alone, a "nur belegte" request that arrived while the
 * unfiltered one was building joined it, and a remembered-only account got a whole year in
 * review (provenance.guard.test.ts, about one run in four).
 */
describe("answerWrapped — a shared build never crosses an entry filter", () => {
  it("builds the recorded-only story separately from a concurrent unfiltered one", async () => {
    loadWrapped.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return recordedOnlyActive() ? null : { year: 2001 };
    });

    const [all, recorded] = await Promise.all([
      runUnfiltered(() => answerWrapped("u-scope", null)),
      runRecordedOnly(() => answerWrapped("u-scope", null)),
    ]);

    expect(loadWrapped).toHaveBeenCalledTimes(2);
    expect(all).toEqual({ kind: "ready", wrapped: { year: 2001 } });
    expect(recorded).toEqual({ kind: "ready", wrapped: null });
  });

  it("still joins a concurrent request for the same population", async () => {
    loadWrapped.mockClear();
    await Promise.all([
      runRecordedOnly(() => answerWrapped("u-join", 2024)),
      runRecordedOnly(() => answerWrapped("u-join", 2024)),
    ]);
    expect(loadWrapped).toHaveBeenCalledTimes(1);
  });
});
