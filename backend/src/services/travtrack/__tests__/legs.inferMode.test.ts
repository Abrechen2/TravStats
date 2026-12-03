import type { StoredPoint } from "../../tripRecording/segments";
import { deriveLegs } from "../legs/derive";
import type { SafePointRow, SafeSpan } from "../readSafe";

/**
 * A segment nobody answered for (owner, 2026-12-03): car by default, train on a rail-speed
 * profile, flagged `modeInferred`. Dense 1 Hz fixes without motion class or reported speed, the
 * shape of a real iPhone day.
 */

const T0 = Date.parse("2026-10-12T00:00:00Z");
const M_PER_DEG = 111_195;

function steady(seconds: number, mps: number): SafeSpan {
  const points: StoredPoint[] = [[T0, 37.5, 127, 5]];
  for (let s = 1; s <= seconds; s++)
    points.push([T0 + s * 1000, 37.5 + (s * mps) / M_PER_DEG, 127, 5]);
  const rows = new WeakMap<StoredPoint, SafePointRow>();
  points.forEach((p, k) =>
    rows.set(p, {
      id: `p${k}`,
      t: new Date(p[0]),
      lat: p[1],
      lon: p[2],
      accuracyM: p[3],
      altitudeM: null,
      speedMps: null,
      course: null,
      motion: null,
      deviceId: "d",
      origin: "companion:d",
      purpose: "everyday",
      seq: BigInt(k),
    })
  );
  return {
    segments: [points],
    rowOf: (p: StoredPoint) => rows.get(p),
    circles: [],
    deleted: [],
    paused: [],
    next: null,
    cursor: null,
  } as SafeSpan;
}

const legsOf = (span: SafeSpan) => deriveLegs(span, { windows: [], overrides: [], stays: [] }).legs;

describe("deriveLegs — the unanswered segment", () => {
  it("a steady motorised stretch no band names is a car, inferred, instead of unknown", () => {
    // 8 m/s (29 km/h) for 20 minutes: too fast for a bike, never above the car band's fast cut.
    const [leg] = legsOf(steady(1200, 8));
    expect(leg).toMatchObject({
      mode: "car",
      modeSource: "auto",
      confidence: "low",
      modeInferred: true,
    });
  });

  it("a rail-speed profile (p85 at 180 km/h) is a train, inferred", () => {
    const [leg] = legsOf(steady(1200, 50));
    expect(leg).toMatchObject({ mode: "train", modeSource: "auto", modeInferred: true });
  });

  it("a walk is still a walk and is not inferred", () => {
    const [leg] = legsOf(steady(1800, 1.2));
    expect(leg).toMatchObject({ mode: "walk", modeInferred: false });
  });

  it("a thin or slow stretch stays unknown rather than becoming a car", () => {
    const legs = legsOf(steady(300, 2.6));
    for (const leg of legs) expect(leg.modeInferred).toBe(false);
    expect(legs.every((l) => l.mode !== "car" && l.mode !== "train")).toBe(true);
  });

  it("a manual correction replaces the inference and is not marked inferred", () => {
    const span = steady(1200, 8);
    const [auto] = legsOf(span);
    const [leg] = deriveLegs(span, {
      windows: [],
      overrides: [{ fromMs: auto.fromMs, untilMs: auto.untilMs, mode: "bus", updatedAtMs: 1 }],
      stays: [],
    }).legs;
    expect(leg).toMatchObject({ mode: "bus", modeSource: "manual", modeInferred: false });
  });
});
