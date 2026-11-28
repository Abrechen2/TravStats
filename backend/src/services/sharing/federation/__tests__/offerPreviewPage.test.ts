import { describe, expect, it } from "@jest/globals";

import {
  MAX_ENTRIES_PER_TRIP,
  MAX_OFFER_PREVIEW_PAGES,
  type OfferPreviewReply,
} from "../../../../schemas/tripSharePeer";
import { collectPages, previewPage } from "../offerLink";
import { ENTRIES_BYTES } from "../entries";
import type { WireEntry } from "../wire/shapes";

/** The paged dry run (link 2026-11-28): pages of one `entries` message, a bounded budget. */
const REV = "a".repeat(64);
let serial = 0;
const entry = (bytes: number) =>
  ({
    entity: "rail",
    shareKey: `k${(serial += 1)}`,
    facts: { pad: "x".repeat(bytes) },
  }) as unknown as WireEntry;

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

describe("collectPages holds a peer to the paged protocol (security review)", () => {
  type Reply = Extract<OfferPreviewReply, { status: "ok" }>;
  const ok = (
    n: number,
    next: number | null | undefined,
    total: number | undefined,
    revision: string | null = REV
  ): Reply =>
    ({
      kind: "offer-preview-reply",
      status: "ok",
      entries: Array.from({ length: n }, () => entry(10)),
      ...(next === undefined ? {} : { next }),
      ...(total === undefined ? {} : { total }),
      ...(revision === null ? {} : { revision }),
    }) as Reply;
  const protocol = () => new Error("protocol");

  it("reads every page of an honest peer", async () => {
    const pages = [ok(50, 1, 70), ok(20, null, 70)];
    await expect(collectPages(async (p) => pages[p] as Reply, protocol)).resolves.toHaveLength(70);
  });

  it("rejects a paged reply without its total", async () => {
    await expect(collectPages(async () => ok(5, null, undefined), protocol)).rejects.toThrow(
      "protocol"
    );
  });

  it("rejects a paged reply without its next", async () => {
    await expect(collectPages(async () => ok(5, undefined, 5), protocol)).rejects.toThrow(
      "protocol"
    );
  });

  it("cuts a peer that sends more entries than the cap, whatever total it claims", async () => {
    let calls = 0;
    await expect(
      collectPages(async (p) => {
        calls += 1;
        return ok(MAX_ENTRIES_PER_TRIP, p + 1, MAX_ENTRIES_PER_TRIP);
      }, protocol)
    ).rejects.toThrow("protocol");
    expect(calls).toBe(2);
  });

  it("rejects more entries than the total claims, and a page that does not move forward", async () => {
    await expect(collectPages(async () => ok(10, null, 5), protocol)).rejects.toThrow("protocol");
    await expect(collectPages(async () => ok(1, 0, 5), protocol)).rejects.toThrow("protocol");
  });

  it("rejects a paged reply without its revision", async () => {
    await expect(collectPages(async () => ok(5, null, 5, null), protocol)).rejects.toThrow(
      "protocol"
    );
  });

  it("a revision that moves between pages asks for a fresh read (null)", async () => {
    const pages = [ok(50, 1, 70), ok(20, null, 70, "c".repeat(64))];
    await expect(collectPages(async (p) => pages[p] as Reply, protocol)).resolves.toBeNull();
  });

  it("a total that moves between pages asks for a fresh read (null)", async () => {
    const pages = [ok(50, 1, 70), ok(20, null, 71)];
    await expect(collectPages(async (p) => pages[p] as Reply, protocol)).resolves.toBeNull();
  });
});

describe("paging stays one picture of the trip (Codex review)", () => {
  type Reply = Extract<OfferPreviewReply, { status: "ok" }>;
  const keyed = (key: string) =>
    ({ entity: "rail", shareKey: key, facts: {} }) as unknown as WireEntry;

  it("serves the entries in one order whatever order they were read in", () => {
    const a = Array.from({ length: 120 }, (_, i) => keyed(`k${String(i).padStart(3, "0")}`));
    const b = [...a].reverse();
    expect(previewPage(a, 1)).toEqual(previewPage(b, 1));
  });

  it("an entry seen on two pages asks for a fresh read (null)", async () => {
    const page = (keys: string[], next: number | null): Reply =>
      ({
        kind: "offer-preview-reply",
        status: "ok",
        entries: keys.map(keyed),
        next,
        total: 3,
        revision: "b".repeat(64),
      }) as Reply;
    const pages = [page(["a", "b"], 1), page(["b"], null)];
    await expect(
      collectPages(
        async (p) => pages[p] as Reply,
        () => new Error("protocol")
      )
    ).resolves.toBeNull();
  });
});
