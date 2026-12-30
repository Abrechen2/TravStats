import type { StoredPoint } from "../../../tripRecording/segments";
import { distanceM } from "../../classify";
import { cleanedForFigures, collapsedRead, collapseSegment } from "../collapse";

/**
 * forgejo#451: a day spent at one place, in and out of a building, drew a wild
 * scribble with kilometres that were never walked.
 */
const MIN = 60_000;
// 1e-3 degrees of latitude is about 111 m.
const at = (min: number, north: number, east = 0, acc: number | null = 20): StoredPoint => [
  min * MIN,
  50 + north / 111_195,
  8 + east / 71_500,
  acc,
];
const length = (s: readonly StoredPoint[]) =>
  s.slice(1).reduce((n, p, i) => {
    const a = s[i];
    return n + distanceM({ lat: a[1], lon: a[2] }, { lat: p[1], lon: p[2] });
  }, 0);

/** Twenty minutes indoors: wandering 20-40 m, with two GPS jumps of 300-400 m. */
const atHome = (): StoredPoint[] => [
  at(0, 0),
  at(1, 30, 10),
  at(2, -25, 20),
  at(3, 10, -30),
  at(3.5, 400, 0),
  at(4, 5, 5),
  at(6, -20, -15),
  at(8, 35, 0),
  at(8.5, 0, 320),
  at(9, 0, 0),
  at(12, 15, -20),
  at(20, 0, 10),
];

describe("collapseSegment (forgejo#451)", () => {
  it("draws a stay at one place as one spot, GPS jumps included", () => {
    const raw = atHome();
    const out = collapseSegment(raw, []);
    expect(out).toHaveLength(raw.length);
    expect(out.map((p) => p[0])).toEqual(raw.map((p) => p[0]));
    expect(length(raw)).toBeGreaterThan(1_500);
    expect(length(out)).toBe(0);
  });

  it("never changes the points it was given", () => {
    const raw = atHome();
    const copy = raw.map((p) => [...p]);
    collapseSegment(raw, []);
    expect(raw).toEqual(copy);
  });

  it("leaves a walk away from the place and back exactly as recorded", () => {
    const walk = [at(21, 80), at(22, 160), at(23, 240), at(24, 320), at(25, 240), at(26, 160)];
    const raw = [...atHome(), ...walk, at(27, 80), at(28, 0)];
    const out = collapseSegment(raw, []);
    expect(out.slice(12, 18)).toEqual(walk);
  });

  it("leaves a journey that never stays exactly as recorded", () => {
    const drive = Array.from({ length: 30 }, (_, i) => at(i, i * 400));
    expect(collapseSegment(drive, [])).toEqual(drive);
  });

  it("does not call five minutes at one place a stay", () => {
    const short = [at(0, 0), at(1, 30), at(2, -20), at(3, 25), at(5, 0)];
    expect(collapseSegment(short, [])).toEqual(short);
  });

  it("never puts the spot inside a privacy zone", () => {
    // Fixes on a ring around a small zone: their middle lies inside it.
    const ring = [at(0, 35), at(3, 0, 35), at(6, -35), at(9, 0, -35), at(12, 35), at(15, 0, 35)];
    const zone = { lat: 50, lon: 8, radiusM: 15 };
    expect(length(collapseSegment(ring, []))).toBe(0);
    expect(collapseSegment(ring, [zone])).toEqual(ring);
  });

  /** The segment, with every read of a vertex counted. */
  const counted = (segment: StoredPoint[]) => {
    const reads = { n: 0 };
    const proxy = new Proxy(segment, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) reads.n += 1;
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    return { proxy, reads };
  };
  const longDrive = () => Array.from({ length: 4_000 }, (_, i) => at(i, i * 400));

  it("does work in proportion to a large day, not to its square", () => {
    const { proxy, reads } = counted(longDrive());
    collapseSegment(proxy, []);
    expect(reads.n).toBeLessThan(4_000 * 30);
  });

  it("does not look through a segment that no chosen day touches", () => {
    const { proxy, reads } = counted(longDrive());
    const read = { segments: [proxy], rowOf: () => undefined, circles: [] };
    const out = collapsedRead(read, [{ fromMs: 10_000 * MIN, untilMs: 11_000 * MIN }]);
    expect(out.segments[0]).toBe(proxy);
    expect(reads.n).toBeLessThan(10);
  });

  it("takes a stay of very many fixes without overflowing the stack", () => {
    const still = Array.from({ length: 300_000 }, (_, i) => at(i / 60, i % 2));
    expect(collapseSegment(still, [])).toHaveLength(still.length);
  });

  it("keeps a bike ride out and back that took under three minutes", () => {
    const ride = [at(20.7, 200), at(21.4, 400), at(22.1, 200)];
    const raw = [...atHome(), ...ride, at(22.8, 0), at(30, 0)];
    const out = collapseSegment(raw, []);
    expect(out.slice(12, 15)).toEqual(ride);
  });

  it("puts a stay on the date line there, not on the other side of the world", () => {
    const fiji = Array.from({ length: 8 }, (_, i): StoredPoint => [
      i * 3 * MIN,
      -17,
      i % 2 ? 179.9998 : -179.9998,
      20,
    ]);
    for (const p of collapseSegment(fiji, [])) expect(Math.abs(p[2])).toBeGreaterThan(179.99);
  });

  it("judges each chosen day on its own, so a longer span draws it the same", () => {
    // Six minutes either side of midnight: no stay on one day alone.
    const night = Array.from({ length: 13 }, (_, i) => at(i, (i % 2) * 40));
    const read = { segments: [night], rowOf: () => undefined, circles: [] };
    const first = { fromMs: 0, untilMs: 6 * MIN };
    const second = { fromMs: 6 * MIN, untilMs: 20 * MIN };
    expect(collapsedRead(read, [first]).segments[0]).toEqual(night);
    expect(collapsedRead(read, [first, second]).segments[0].slice(0, 6)).toEqual(night.slice(0, 6));
  });

  it("leaves the coarse fixes of an unchosen neighbouring day in the figures", () => {
    const night = [at(0, 0), at(1, 1000, 0, 2000), at(2, 0), at(30, 0), at(31, 5)];
    const read = { segments: [night], rowOf: () => undefined, circles: [] };
    const out = cleanedForFigures(read, [{ fromMs: 20 * MIN, untilMs: 40 * MIN }]);
    expect(out.segments[0].slice(0, 3)).toEqual(night.slice(0, 3));
  });
});
