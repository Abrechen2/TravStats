import type { StoredPoint } from "../../tripRecording/segments";
import { deriveLegs } from "../legs/derive";
import type { SafePointRow, SafeSpan } from "../readSafe";

/**
 * A queue inside a drive (prod 09.12.2026: half an hour at 1-5 m/s between two stretches at
 * speed). The phone reported "automotive" throughout; the slow stretch fell between the bands
 * and read "unknown", so the drive came out as three legs. It is one drive, and low speed alone
 * never turns it into a stay.
 */

const MIN = 60_000;
const M = 111_195;
const T0 = Date.parse("2026-12-09T06:53:00Z");

type Step = { minutes: number; mps: number; motion: string; reported?: number };

/** A northbound track, one fix every 5 s, in the given steps. */
function span(steps: Step[]): SafeSpan {
  const rows = new WeakMap<StoredPoint, SafePointRow>();
  const seg: StoredPoint[] = [];
  let t = T0;
  let north = 0;
  for (const step of steps) {
    for (let k = 0; k < (step.minutes * 60) / 5; k++) {
      t += 5000;
      north += step.mps * 5;
      const p: StoredPoint = [t, 47.8 + north / M, 12.1, 3];
      rows.set(p, {
        id: `p${seg.length}`,
        t: new Date(t),
        lat: p[1],
        lon: p[2],
        accuracyM: 3,
        altitudeM: null,
        speedMps: step.reported ?? step.mps,
        course: null,
        motion: step.motion,
        deviceId: "d",
        origin: "companion:d",
        purpose: "everyday",
        seq: BigInt(seg.length),
      });
      seg.push(p);
    }
  }
  return {
    segments: [seg],
    rowOf: (p: StoredPoint) => rows.get(p),
    circles: [],
    deleted: [],
    paused: [],
    next: null,
    cursor: null,
  } as SafeSpan;
}

const run = (read: SafeSpan) => deriveLegs(read, { windows: [], overrides: [], stays: [] });

describe("deriveLegs — a queue is part of the drive", () => {
  it("keeps a half-hour crawl between two stretches at speed in ONE car leg, with no stop", () => {
    const { legs, stops } = run(
      span([
        { minutes: 6, mps: 20, motion: "automotive" },
        { minutes: 30, mps: 2, motion: "automotive" },
        { minutes: 30, mps: 25, motion: "automotive" },
      ])
    );
    expect(stops).toHaveLength(0);
    expect(legs).toHaveLength(1);
    expect(legs[0]).toMatchObject({ mode: "car", fromMs: T0 + 5000 });
    expect(legs[0].untilMs - legs[0].fromMs).toBeGreaterThan(65 * MIN);
  });

  it("does not take a crawl whose reported speed contradicts the fixes as part of the drive", () => {
    const { legs } = run(
      span([
        { minutes: 6, mps: 20, motion: "automotive" },
        { minutes: 30, mps: 2, motion: "automotive", reported: 20 },
        { minutes: 30, mps: 25, motion: "automotive" },
      ])
    );
    expect(legs.length).toBeGreaterThan(1);
  });

  it("does not read a person walking slowly as a car: the phone's own class decides", () => {
    const { legs } = run(span([{ minutes: 30, mps: 1.2, motion: "walking" }]));
    expect(legs.map((l) => l.mode)).toEqual(["walk"]);
  });

  it("never turns a crawl into a stay, however slow", () => {
    const { stops, legs } = run(span([{ minutes: 40, mps: 0.7, motion: "automotive" }]));
    expect(stops).toHaveLength(0);
    expect(legs).toHaveLength(1);
  });
});
