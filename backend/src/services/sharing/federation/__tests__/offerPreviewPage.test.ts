import { describe, expect, it } from "@jest/globals";

import {
  MAX_ENTRIES_PER_TRIP,
  MAX_OFFER_PREVIEW_PAGES,
  type OfferPreviewReply,
} from "../../../../schemas/tripSharePeer";
import { collectPages, previewPage, withoutOmittedLines } from "../offerLink";
import { ENTRIES_BYTES } from "../entries";
import { wireEntrySchema, type WireEntry } from "../wire/shapes";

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
      if (!("status" in reply) || reply.status !== "ok") throw new Error("expected a page");
      seen += reply.entries.length;
      page = reply.next ?? null;
    }
    expect(seen).toBe(6);
  });

  it("an empty trip is one empty last page", () => {
    expect(previewPage([], 0)).toMatchObject({ status: "ok", entries: [], next: null, total: 0 });
  });

  it("stays too large for an entry larger than a page, or more pages than the budget", () => {
    expect(previewPage([entry(ENTRIES_BYTES + 10)], 0)).toMatchObject({
      refused: { limit: "entry-bytes" },
    });
    const huge = Array.from({ length: MAX_OFFER_PREVIEW_PAGES * 2 + 2 }, () =>
      entry(Math.floor(ENTRIES_BYTES / 2) + 1)
    );
    expect(previewPage(huge, 0)).toMatchObject({ refused: { limit: "pages" } });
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

describe("a camper trip with long road legs is compared (rc.52, Portugal link)", () => {
  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  /** One road leg of 4,500 points: under the wire's 5,000-point cap, about 160 KB as JSON. */
  const line = (seed: number) =>
    Array.from({ length: 4_500 }, (_, i) => [-8.123456789 + i * 1e-4 + seed, 38.987654321]);
  const station = (n: number) => ({
    key: uuid(1_000 + n),
    routeOrderIdx: n,
    orderIdx: n,
    domain: null,
    title: `Stellplatz ${n}`,
    description: null,
    startDate: null,
    endDate: null,
    lat: 38.7,
    lon: -9.1,
    startUtc: null,
    endUtc: null,
    stopZone: "Europe/Lisbon",
    precision: null,
    overnight: true,
    viaPoint: false,
    countryVisitKind: "visited",
    lodgingStayRef: null,
  });
  const roadtrip = (): WireEntry => ({
    entity: "roadtrip",
    shareKey: uuid(1),
    facts: {
      name: "Portugal mit dem Wohnmobil",
      mode: "car",
      orderIdx: 0,
      vehicle: "camper",
      vehicleName: null,
      stations: Array.from({ length: 16 }, (_, i) => station(i)),
      routeLegs: Array.from({ length: 15 }, (_, i) => ({
        fromKey: uuid(1_000 + i),
        toKey: uuid(1_001 + i),
        ferryKey: null,
        distanceKm: 120,
        source: "osrm",
        mode: "car",
        confidence: "high",
        waypoints: { type: "LineString", coordinates: line(i) },
        drivingMinutes: 90,
      })),
    },
  });
  const stays = Array.from({ length: 16 }, (_, i) => keyedStay(i));
  function keyedStay(i: number): WireEntry {
    return { entity: "lodgingStay", shareKey: uuid(5_000 + i), facts: {} } as unknown as WireEntry;
  }

  it("the fixture is a real wire entry, larger than one preview page", () => {
    expect(wireEntrySchema.safeParse(roadtrip()).success).toBe(true);
    expect(JSON.stringify(roadtrip()).length).toBeGreaterThan(ENTRIES_BYTES);
  });

  it("is refused without omitLines, as rc.51 refused it", () => {
    expect(previewPage([roadtrip(), ...stays], 0)).toMatchObject({
      refused: { limit: "entry-bytes", entity: "roadtrip" },
    });
  });

  it("is served with omitLines: the road trip without its lines, named in linesOmitted", () => {
    const entries = [roadtrip(), ...stays];
    const got: WireEntry[] = [];
    const omitted: unknown[] = [];
    let page: number | null = 0;
    while (page !== null) {
      const reply = previewPage(entries, page, true);
      if (!("status" in reply) || reply.status !== "ok") throw new Error("expected a page");
      got.push(...(reply.entries as WireEntry[]));
      omitted.push(...(reply.linesOmitted ?? []));
      page = reply.next ?? null;
    }
    expect(got).toHaveLength(17);
    expect(omitted).toEqual([{ entity: "roadtrip", shareKey: uuid(1) }]);
    const slim = got.find((e) => e.entity === "roadtrip") as WireEntry;
    expect(wireEntrySchema.safeParse(slim).success).toBe(true);
    const legs = slim.facts.routeLegs as { waypoints: unknown; distanceKm: number }[];
    expect(legs).toHaveLength(15);
    expect(legs.every((l) => l.waypoints === null && l.distanceKm === 120)).toBe(true);
  });

  it("the spoke compares no line for an entry sent without its lines", () => {
    const leg = (km: number, waypoints: unknown) => ({
      fromKey: "a",
      toKey: "b",
      distanceKm: km,
      waypoints,
    });
    const line = {
      type: "LineString",
      coordinates: [
        [-9.1, 38.7],
        [-8.6, 41.1],
      ],
    };
    const pair = (thereKm: number) => ({
      entity: "roadtrip" as const,
      here: { shareKey: null, facts: { name: "Hier", routeLegs: [leg(120, line)] } },
      there: { shareKey: uuid(1), facts: { name: "Dort", routeLegs: [leg(thereKm, null)] } },
      conflicts: ["routeLegs", "name"],
      linked: false,
    });
    const omitted = { linesOmitted: new Set([`roadtrip:${uuid(1)}`]) };
    const same = withoutOmittedLines(
      { pairs: [pair(120)], onlyHere: [], onlyThere: [] } as never,
      omitted
    );
    expect(same.pairs[0]?.conflicts).toEqual(["name"]);

    // Codex review: a leg that differs beside its line is still a difference, and "theirs" then
    // carries this side's line, never a leg without one.
    const other = withoutOmittedLines(
      { pairs: [pair(150)], onlyHere: [], onlyThere: [] } as never,
      omitted
    );
    expect(other.pairs[0]?.conflicts).toEqual(["routeLegs", "name"]);
    expect(other.pairs[0]?.there.facts.routeLegs).toEqual([leg(150, line)]);
  });
});
