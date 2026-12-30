import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore, type StoreApi } from "zustand/vanilla";

import { threeWayMerge } from "../webPrefsMerge";
import {
  PENDING_STORAGE_KEY,
  createWebPrefsSync,
  type StoredSection,
  type WebPrefSectionDef,
  type WebPrefsSync,
  type WebPrefsTransport,
  type WebPrefsWrite,
} from "../webPrefsSync";

/**
 * The sync engine against a fake server that implements the contract of
 * `docs/superpowers/specs/2026-12-29-web-prefs-condition.md` (forgejo#466):
 * `ifUpdatedAt`, equal value = not stale, the stamp always moves. The
 * sequences are the ones of the issue: two devices, different keys / same key,
 * a lost answer, a restart with an undelivered edit.
 */

type Colors = Record<string, string>;

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

type Device = ReturnType<typeof device>;

/** One device. `storage` is its localStorage; the store survives a "restart". */
function device(initial: Colors = {}, defaults: Colors = {}) {
  const store: StoreApi<{ colors: Colors }> = createStore(() => ({ colors: initial }));
  const section: WebPrefSectionDef = {
    name: "domainColors",
    read: () => store.getState().colors,
    isDefault: (v) => JSON.stringify(v) === JSON.stringify(defaults),
    defaultValue: defaults,
    apply: (v) => store.setState({ colors: v as Colors }),
    subscribe: (cb) =>
      store.subscribe((s, p) => {
        if (s.colors !== p.colors) cb();
      }),
  };
  return { store, storage: memoryStorage(), sections: [section] };
}

const sortedKeys = (o: object) => Object.keys(o).sort();

function contractServer(initial: Record<string, StoredSection> = {}) {
  let sections: Record<string, StoredSection> = structuredClone(initial);
  let lose: number[] = []; // 1-based put calls whose ANSWER is lost (applied, then offline)
  let calls = 0;
  const equal = (a: unknown, b: unknown) =>
    JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
  const sortKeys = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sortKeys)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.entries(v)
              .sort(([a], [b]) => (a < b ? -1 : 1))
              .map(([k, x]) => [k, sortKeys(x)])
          )
        : v;
  const transport = {
    get: vi.fn(async () => ({ sections: structuredClone(sections), updatedAt: null })),
    put: vi.fn(async (incoming: Record<string, WebPrefsWrite>) => {
      calls += 1;
      const stale: string[] = [];
      const next = { ...sections };
      const now = Date.now();
      for (const [name, entry] of Object.entries(incoming)) {
        const current = sections[name];
        if (entry.ifUpdatedAt !== undefined) {
          if (current && equal(current.value, entry.value)) continue;
          const ok =
            entry.ifUpdatedAt === null
              ? !current
              : !!current && Date.parse(entry.ifUpdatedAt) === Date.parse(current.updatedAt);
          if (!ok) {
            stale.push(name);
            continue;
          }
          const at = Math.min(Date.parse(entry.updatedAt), now);
          next[name] = {
            value: structuredClone(entry.value),
            updatedAt: new Date(
              current ? Math.max(at, Date.parse(current.updatedAt) + 1) : at
            ).toISOString(),
          };
          continue;
        }
        if (current && Date.parse(entry.updatedAt) < Date.parse(current.updatedAt)) {
          stale.push(name);
          continue;
        }
        next[name] = { value: structuredClone(entry.value), updatedAt: entry.updatedAt };
      }
      sections = next;
      if (lose.includes(calls)) throw new Error("offline");
      return { sections: structuredClone(sections), updatedAt: null, stale, dropped: [] };
    }),
  } satisfies WebPrefsTransport;
  return {
    transport,
    get sections() {
      return sections;
    },
    loseAnswerOfCall: (n: number) => void (lose = [...lose, n]),
    callNo: () => calls,
  };
}

const syncs: WebPrefsSync[] = [];
function startSync(dev: Device, server: ReturnType<typeof contractServer>) {
  const sync = createWebPrefsSync({
    sections: dev.sections,
    transport: server.transport,
    storage: dev.storage,
    userId: "user-1",
    debounceMs: 1000,
    retryBaseMs: 2000,
    failuresBeforeNotice: 9,
  });
  syncs.push(sync);
  return sync;
}

const T0 = "2026-10-01T00:00:00.000Z";
const seed = () => contractServer({ domainColors: { value: {}, updatedAt: T0 } });
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("web prefs sync — conditional writes (forgejo#466)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-04T12:00:00.000Z"));
  });
  afterEach(() => {
    for (const s of syncs.splice(0)) s.stop();
    vi.useRealTimers();
  });

  it("sends the stamp an edit was made on", async () => {
    const dev = device();
    const server = seed();
    await startSync(dev, server).start();
    dev.store.setState({ colors: { flight: "#111111" } });
    await tick(1000);
    expect(server.transport.put.mock.calls[0][0].domainColors.ifUpdatedAt).toBe(T0);
  });

  it("keeps both devices' changes when they changed different keys", async () => {
    const [a, b] = [device(), device()];
    const server = seed();
    const [syncA, syncB] = [startSync(a, server), startSync(b, server)];
    await syncA.start();
    await syncB.start();

    a.store.setState({ colors: { flight: "#aa0000" } });
    await tick(500);
    b.store.setState({ colors: { rail: "#0000bb" } });
    await tick(5000);

    expect(server.sections.domainColors.value).toEqual({ flight: "#aa0000", rail: "#0000bb" });
    expect(b.store.getState().colors).toEqual({ flight: "#aa0000", rail: "#0000bb" });
    await syncA.refresh();
    expect(a.store.getState().colors).toEqual({ flight: "#aa0000", rail: "#0000bb" });
    expect(b.storage.data.has(PENDING_STORAGE_KEY)).toBe(false);
  });

  it("lets the newer edit win when both devices changed the same key", async () => {
    const [a, b] = [device(), device()];
    const server = seed();
    const [syncA, syncB] = [startSync(a, server), startSync(b, server)];
    await syncA.start();
    await syncB.start();

    a.store.setState({ colors: { flight: "#aa0000", air: "#010101" } });
    await tick(300);
    b.store.setState({ colors: { flight: "#0000bb" } }); // later than A's edit, delivered after it
    await tick(5000);

    expect(server.sections.domainColors.value).toEqual({ flight: "#0000bb", air: "#010101" });
  });

  it("lets the stored value win when it is newer than the delivered edit", async () => {
    const [a, b] = [device(), device()];
    const server = seed();
    const [syncA, syncB] = [startSync(a, server), startSync(b, server)];
    await syncA.start();
    await syncB.start();

    b.store.setState({ colors: { flight: "#0000bb" } }); // made first, delivered last
    await tick(200);
    a.store.setState({ colors: { flight: "#aa0000" } });
    // A's edit is the newer one but reaches the server first.
    await syncA.flush();
    await syncB.flush();
    await tick(5000);

    expect(server.sections.domainColors.value).toEqual({ flight: "#aa0000" });
    expect(b.store.getState().colors).toEqual({ flight: "#aa0000" });
  });

  it("does not duplicate or revert after a lost answer followed by another edit", async () => {
    const dev = device();
    const server = seed();
    server.loseAnswerOfCall(1);
    await startSync(dev, server).start();

    dev.store.setState({ colors: { flight: "#111111" } });
    await tick(1000); // applied on the server, answer lost
    expect(server.sections.domainColors.value).toEqual({ flight: "#111111" });
    dev.store.setState({ colors: { flight: "#111111", rail: "#222222" } });
    await tick(10_000);

    expect(server.sections.domainColors.value).toEqual({ flight: "#111111", rail: "#222222" });
    expect(dev.storage.data.has(PENDING_STORAGE_KEY)).toBe(false);
    // The last write was accepted, not refused again and again.
    const calls = server.transport.put.mock.calls.length;
    await tick(30_000);
    expect(server.transport.put.mock.calls.length).toBe(calls);
  });

  it("treats the repeat after a lost answer as delivered and edits on the new stamp", async () => {
    const dev = device();
    const server = seed();
    server.loseAnswerOfCall(1);
    await startSync(dev, server).start();

    dev.store.setState({ colors: { flight: "#111111" } });
    await tick(1000 + 2000); // lost answer, then the retry (equal value → not stale)
    expect(server.transport.put).toHaveBeenCalledTimes(2);
    dev.store.setState({ colors: { flight: "#333333" } });
    await tick(1000);

    const third = server.transport.put.mock.calls[2][0].domainColors;
    // The retry stored the value; the next edit is made on the stamp it got.
    expect(third.ifUpdatedAt).not.toBe(T0);
    expect(Date.parse(third.ifUpdatedAt as string)).toBeGreaterThan(Date.parse(T0));
    expect(server.sections.domainColors.value).toEqual({ flight: "#333333" });
    expect(server.transport.put).toHaveBeenCalledTimes(3); // no extra round for a stale
  });

  it("does not let a device's untouched defaults overwrite the other device's first change", async () => {
    const defaults = { opacity: "0.4", tint: "none" };
    const [a, b] = [device(defaults, defaults), device(defaults, defaults)];
    const server = contractServer(); // nothing stored yet
    const [syncA, syncB] = [startSync(a, server), startSync(b, server)];
    await syncA.start();
    await syncB.start();

    a.store.setState({ colors: { ...defaults, opacity: "0.9" } });
    await tick(300);
    b.store.setState({ colors: { ...defaults, tint: "warm" } });
    await tick(5000);

    expect(server.sections.domainColors.value).toEqual({ opacity: "0.9", tint: "warm" });
  });

  it("delivers an edit that survived a restart, merged with what changed meanwhile", async () => {
    const a = device();
    const b = device();
    const server = seed();
    const syncA = startSync(a, server);
    await syncA.start();
    // A goes offline: the write fails, the edit stays pending with its base.
    server.transport.put.mockRejectedValueOnce(new Error("offline"));
    a.store.setState({ colors: { flight: "#aa0000" } });
    await tick(1000);
    syncA.stop();
    const saved = JSON.parse(a.storage.data.get(PENDING_STORAGE_KEY)!);
    expect(saved.bases.domainColors).toEqual({ value: {}, stamp: T0 });

    // Meanwhile another device changed another key.
    await startSync(b, server).start();
    b.store.setState({ colors: { rail: "#0000bb" } });
    await tick(2000);

    // "Restart": a new engine over the same storage and store.
    await startSync(a, server).start();
    await tick(5000);

    expect(server.sections.domainColors.value).toEqual({ flight: "#aa0000", rail: "#0000bb" });
  });

  it("still loads a pending record saved before bases existed — sent unconditionally", async () => {
    const dev = device({ flight: "#aa0000" });
    dev.storage.setItem(
      PENDING_STORAGE_KEY,
      JSON.stringify({ userId: "user-1", sections: { domainColors: "2026-10-03T00:00:00.000Z" } })
    );
    const server = seed();
    await startSync(dev, server).start();
    await tick(1000);
    const sent = server.transport.put.mock.calls[0][0].domainColors;
    expect(sent).not.toHaveProperty("ifUpdatedAt");
    expect(server.sections.domainColors.value).toEqual({ flight: "#aa0000" });
  });

  it("sends an edit made while a PUT is in flight on the stamp that PUT returned", async () => {
    const dev = device();
    const server = seed();
    const real = server.transport.put.getMockImplementation()!;
    let release!: () => void;
    server.transport.put.mockImplementationOnce(async (body) => {
      await new Promise<void>((r) => (release = r));
      return real(body);
    });
    await startSync(dev, server).start();

    dev.store.setState({ colors: { flight: "#111111" } });
    await tick(1000); // first PUT in flight
    dev.store.setState({ colors: { flight: "#111111", rail: "#222222" } });
    release();
    await tick(5000);

    expect(server.transport.put).toHaveBeenCalledTimes(2);
    expect(server.sections.domainColors.value).toEqual({ flight: "#111111", rail: "#222222" });
    expect(dev.storage.data.has(PENDING_STORAGE_KEY)).toBe(false);
  });

  it("ignores a GET answer older than the stamp a PUT already returned", async () => {
    const dev = device();
    const server = seed();
    const sync = startSync(dev, server);
    await sync.start();
    const oldState = { sections: structuredClone(server.sections), updatedAt: null };

    dev.store.setState({ colors: { flight: "#111111" } });
    await tick(1000); // delivered
    server.transport.get.mockResolvedValueOnce(oldState); // an answer that was overtaken
    await sync.refresh();

    expect(dev.store.getState().colors).toEqual({ flight: "#111111" });
  });
});

describe("web prefs sync — a lost answer and an undo (forgejo#466)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-04T12:00:00.000Z"));
  });
  afterEach(() => {
    for (const s of syncs.splice(0)) s.stop();
    vi.useRealTimers();
  });

  it("keeps a switch off after: on, answer lost, off", async () => {
    const dev = device({ solid: "off" });
    const server = contractServer({ domainColors: { value: { solid: "off" }, updatedAt: T0 } });
    server.loseAnswerOfCall(1);
    await startSync(dev, server).start();

    dev.store.setState({ colors: { solid: "on" } });
    await tick(1000); // stored on the server, answer lost
    dev.store.setState({ colors: { solid: "off" } }); // back to the base value
    await tick(10_000);

    expect(server.sections.domainColors.value).toEqual({ solid: "off" });
    expect(dev.store.getState().colors).toEqual({ solid: "off" });
    expect(dev.storage.data.has(PENDING_STORAGE_KEY)).toBe(false);
  });

  it("keeps a switch off when the tab was killed between the lost answer and the undo", async () => {
    const dev = device({ solid: "off" });
    const server = contractServer({ domainColors: { value: { solid: "off" }, updatedAt: T0 } });
    server.loseAnswerOfCall(1);
    const first = startSync(dev, server);
    await first.start();

    dev.store.setState({ colors: { solid: "on" } });
    await tick(1000);
    first.stop();
    expect(JSON.parse(dev.storage.data.get(PENDING_STORAGE_KEY)!).attempts.domainColors).toEqual([
      { solid: "on" },
    ]);
    dev.store.setState({ colors: { solid: "off" } }); // made while no engine ran
    await startSync(dev, server).start();
    await tick(10_000);

    expect(server.sections.domainColors.value).toEqual({ solid: "off" });
    expect(dev.store.getState().colors).toEqual({ solid: "off" });
  });

  it("does not bring back a key that was added (answer lost) and then deleted", async () => {
    const dev = device({});
    const server = seed();
    server.loseAnswerOfCall(1);
    await startSync(dev, server).start();

    dev.store.setState({ colors: { flight: "#111111" } });
    await tick(1000);
    dev.store.setState({ colors: {} });
    await tick(10_000);

    expect(server.sections.domainColors.value).toEqual({});
    expect(dev.store.getState().colors).toEqual({});
  });

  it("still keeps another device's key written in between", async () => {
    const [a, b] = [device(), device()];
    const server = seed();
    server.loseAnswerOfCall(1);
    await startSync(a, server).start();
    await startSync(b, server).start();

    a.store.setState({ colors: { flight: "#111111" } });
    await tick(1000); // A's write lands, the answer is lost
    b.store.setState({ colors: { rail: "#0000bb" } });
    await tick(500);
    await tick(10_000);

    // The server's value then held B's key as well, so it matched no attempt of
    // A: the ordinary three-way merge applies and both keys survive.
    expect(server.sections.domainColors.value).toEqual({ flight: "#111111", rail: "#0000bb" });
  });

  it("with an undo in that case the ordinary merge applies: B's key survives, A's undone key may return", async () => {
    const [a, b] = [device(), device()];
    const server = seed();
    server.loseAnswerOfCall(1);
    await startSync(a, server).start();
    await startSync(b, server).start();

    a.store.setState({ colors: { flight: "#111111" } });
    await tick(1000);
    b.store.setState({ colors: { rail: "#0000bb" } });
    await tick(500);
    a.store.setState({ colors: {} });
    await tick(10_000);

    expect(server.sections.domainColors.value).toMatchObject({ rail: "#0000bb" });
  });

  it("says the account's value now applies when it gives up merging, not that this device's stays (forgejo#466)", async () => {
    const dev = device();
    const server = seed();
    const onFailure = vi.fn();
    let round = 0;
    // Another device writes before every attempt, so each one is stale.
    server.transport.put.mockImplementation(async () => ({
      sections: {
        domainColors: {
          value: { rail: `#00000${++round}` },
          updatedAt: new Date(Date.parse(T0) + round).toISOString(),
        },
      },
      updatedAt: null,
      stale: ["domainColors"],
      dropped: [],
    }));
    const sync = createWebPrefsSync({
      sections: dev.sections,
      transport: server.transport,
      storage: dev.storage,
      userId: "user-1",
      debounceMs: 1000,
      retryBaseMs: 2000,
      onFailure,
      warn: vi.fn(),
    });
    syncs.push(sync);
    await sync.start();

    dev.store.setState({ colors: { flight: "#111111" } });
    await tick(120_000);

    expect(dev.store.getState().colors).toEqual({ rail: `#00000${round}` });
    expect(onFailure.mock.calls).toEqual([["replaced"]]);
  });

  it("does not claim the account's value when this device cannot apply it (forgejo#466)", async () => {
    const dev = device();
    dev.sections[0] = {
      ...dev.sections[0],
      apply: () => {
        throw new Error("broken");
      },
    };
    const server = seed();
    const onFailure = vi.fn();
    let round = 0;
    // Another device writes before every attempt, so each one is stale.
    server.transport.put.mockImplementation(async () => ({
      sections: {
        domainColors: {
          value: { rail: `#00000${++round}` },
          updatedAt: new Date(Date.parse(T0) + round).toISOString(),
        },
      },
      updatedAt: null,
      stale: ["domainColors"],
      dropped: [],
    }));
    const sync = createWebPrefsSync({
      sections: dev.sections,
      transport: server.transport,
      storage: dev.storage,
      userId: "user-1",
      debounceMs: 1000,
      retryBaseMs: 2000,
      onFailure,
      warn: vi.fn(),
    });
    syncs.push(sync);
    await sync.start();

    dev.store.setState({ colors: { flight: "#111111" } });
    await tick(120_000);

    expect(onFailure.mock.calls.flat()).not.toContain("replaced");
  });

  it("does not claim the account's value when this device silently fails to store it (forgejo#466)", async () => {
    const dev = device();
    dev.sections[0] = {
      ...dev.sections[0],
      apply: () => {},
    };
    const server = seed();
    const onFailure = vi.fn();
    let round = 0;
    // Another device writes before every attempt, so each one is stale.
    server.transport.put.mockImplementation(async () => ({
      sections: {
        domainColors: {
          value: { rail: `#00000${++round}` },
          updatedAt: new Date(Date.parse(T0) + round).toISOString(),
        },
      },
      updatedAt: null,
      stale: ["domainColors"],
      dropped: [],
    }));
    const sync = createWebPrefsSync({
      sections: dev.sections,
      transport: server.transport,
      storage: dev.storage,
      userId: "user-1",
      debounceMs: 1000,
      retryBaseMs: 2000,
      onFailure,
      warn: vi.fn(),
    });
    syncs.push(sync);
    await sync.start();

    dev.store.setState({ colors: { flight: "#111111" } });
    await tick(120_000);

    expect(onFailure.mock.calls.flat()).not.toContain("replaced");
  });
});

describe("threeWayMerge", () => {
  it("takes the side that changed a key, recursively, and the winner on a clash", () => {
    const base = { a: 1, n: { x: 1, y: 1 }, list: [1] };
    const local = { a: 2, n: { x: 1, y: 5 }, list: [1, 2] };
    const server = { a: 1, n: { x: 9, y: 1 }, list: [1] };
    expect(threeWayMerge(base, local, server, true)).toEqual({
      a: 2,
      n: { x: 9, y: 5 },
      list: [1, 2],
    });
    expect(threeWayMerge({ k: 1 }, { k: 2 }, { k: 3 }, false)).toEqual({ k: 3 });
    expect(threeWayMerge({ k: 1 }, { k: 2 }, { k: 3 }, true)).toEqual({ k: 2 });
  });

  it("keeps a key one side deleted and the other left alone as deleted", () => {
    expect(threeWayMerge({ a: 1, b: 2 }, { b: 2 }, { a: 1, b: 2, c: 3 }, false)).toEqual({
      b: 2,
      c: 3,
    });
  });

  it("compares equal values whatever the key order", () => {
    expect(sortedKeys(threeWayMerge({}, { a: 1, b: 2 }, { b: 2, a: 1 }, false) as object)).toEqual([
      "a",
      "b",
    ]);
  });
});
