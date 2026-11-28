import { describe, expect, it } from "@jest/globals";

import { MAX_OFFER_PREVIEW_PAGES } from "../../../../schemas/tripSharePeer";
import { previewPage } from "../offerLink";
import { ENTRIES_BYTES } from "../entries";
import type { WireEntry } from "../wire/shapes";

/** The paged dry run (link 2026-11-28): pages of one `entries` message, a bounded budget. */
const entry = (bytes: number) =>
  ({ entity: "rail", shareKey: "k", facts: { pad: "x".repeat(bytes) } }) as unknown as WireEntry;

describe("previewPage", () => {
  it("serves a trip larger than one reply in pages that name the next one and the total", () => {
    const entries = Array.from({ length: 6 }, () => entry(Math.floor(ENTRIES_BYTES / 3)));
    const first = previewPage(entries, 0);
    expect(first).toMatchObject({ status: "ok", next: 1, total: 6 });
    let seen = 0;
    let page: number | null = 0;
    while (page !== null) {
      const reply = previewPage(entries, page);
      if (reply.status !== "ok") throw new Error("expected a page");
      seen += reply.entries.length;
      page = reply.next ?? null;
    }
    expect(seen).toBe(6);
  });

  it("an empty trip is one empty last page", () => {
    expect(previewPage([], 0)).toMatchObject({ status: "ok", entries: [], next: null, total: 0 });
  });

  it("stays too large for an entry larger than a page, or more pages than the budget", () => {
    expect(previewPage([entry(ENTRIES_BYTES + 10)], 0)).toMatchObject({ status: "tooLarge" });
    const huge = Array.from({ length: MAX_OFFER_PREVIEW_PAGES * 2 + 2 }, () =>
      entry(Math.floor(ENTRIES_BYTES / 2) + 1)
    );
    expect(previewPage(huge, 0)).toMatchObject({ status: "tooLarge" });
  });
});
