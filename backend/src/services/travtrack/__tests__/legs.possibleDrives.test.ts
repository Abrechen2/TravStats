import { withPossibleDrives } from "../legs/possibleDrives";
import type { Leg, Stop } from "../legs/types";

/**
 * A silence between two stops that lie apart is "a possible drive": shown, never routed. The
 * morning of 09.12.2026 held a stay at home and one at work and nothing between them.
 */

const MIN = 60_000;
const T = Date.parse("2026-12-09T00:00:00Z");
const M = 111_195;
const NO_HOLES = { segments: [], deleted: [], paused: [], removedAtMs: [] };

const stop = (fromMin: number, untilMin: number, km: number, extra: Partial<Stop> = {}): Stop => ({
  fromMs: T + fromMin * MIN,
  untilMs: T + untilMin * MIN,
  anchor: { lat: 47.8 + (km * 1000) / M, lon: 12.1 },
  stayRef: null,
  place: null,
  folded: null,
  ...extra,
});
const realLeg = (fromMin: number, untilMin: number): Leg =>
  ({
    id: "real",
    fromMs: T + fromMin * MIN,
    untilMs: T + untilMin * MIN,
    mode: "car",
    ranges: [{ segment: 0, from: 0, to: 9 }],
  }) as Leg;

describe("withPossibleDrives", () => {
  it("adds a possible drive between two stops 40 km apart with no fix between them", () => {
    const legs = withPossibleDrives([], [stop(0, 473, 0), stop(540, 800, 40)], NO_HOLES);
    expect(legs).toHaveLength(1);
    expect(legs[0]).toMatchObject({
      possible: true,
      mode: "unknown",
      fromMs: T + 473 * MIN,
      untilMs: T + 540 * MIN,
      ranges: [],
      avgSpeedMps: null,
      confidence: "low",
    });
    expect(legs[0].distanceM).toBeGreaterThan(39_000);
  });

  it("adds nothing where a real leg already covers the gap", () => {
    const real = realLeg(473, 540);
    expect(withPossibleDrives([real], [stop(0, 473, 0), stop(540, 800, 40)], NO_HOLES)).toEqual([
      real,
    ]);
  });

  it("adds nothing for stops closer than a kilometre or for a straight line no vehicle covers", () => {
    expect(withPossibleDrives([], [stop(0, 60, 0), stop(120, 200, 0.5)], NO_HOLES)).toEqual([]);
    expect(withPossibleDrives([], [stop(0, 60, 0), stop(65, 200, 900)], NO_HOLES)).toEqual([]);
  });

  it("stays silent where the gap holds a deleted range, a pause or a privacy cut", () => {
    const stops = [stop(0, 60, 0), stop(120, 200, 40)];
    const inGap = { fromMs: T + 70 * MIN, untilMs: T + 80 * MIN };
    expect(withPossibleDrives([], stops, { ...NO_HOLES, deleted: [inGap] })).toEqual([]);
    expect(
      withPossibleDrives([], stops, {
        ...NO_HOLES,
        paused: [{ ...inGap, deviceId: "d", reason: "x" }],
      })
    ).toEqual([]);
    expect(withPossibleDrives([], stops, { ...NO_HOLES, removedAtMs: [T + 90 * MIN] })).toEqual([]);
  });

  it("adds nothing where a fix lies between the stops, even one too short to make a leg", () => {
    const stops = [stop(0, 60, 0), stop(120, 200, 40)];
    const fix: [number, number, number, number] = [T + 90 * MIN, 47.8, 12.1, 5];
    expect(withPossibleDrives([], stops, { ...NO_HOLES, segments: [[fix]] })).toEqual([]);
  });

  it("does not guess across a stop that runs past the day's edge", () => {
    expect(
      withPossibleDrives([], [stop(0, 60, 0, { openEnd: true }), stop(120, 200, 40)], NO_HOLES)
    ).toEqual([]);
  });
});
