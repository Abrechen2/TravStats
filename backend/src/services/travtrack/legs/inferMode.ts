import type { StoredPoint } from "../../tripRecording/segments";
import type { SafePointRow } from "../readSafe";
import { RAIL_P85_KMH } from "../../locationEvidence/journeys/segment";
import {
  CAR_FOOT_RUN_MAX_MS,
  CYCLE_P50_MPS,
  SPEED_MIN_DISTANCE_M,
  SPEED_MIN_MOVING_MS,
  SPEED_MIN_STEPS,
  movingSteps,
  quantile,
} from "./speedMode";

/**
 * The mode of a stretch nobody answered for (owner, 2026-12-03): "everything I do not say is
 * car first; a train you know by the track lying on a train line". The inbox no longer asks per
 * segment, so a motorised stretch that neither the phone's motion class, the speed bands nor a
 * logbook entry named is not left `unknown`:
 *
 * - `train` when the speed profile reads like rail (85th percentile at the journey detector's
 *   `RAIL_P85_KMH`). There is no rail-geometry matcher for a recorded track in this server
 *   (rail geometry exists per logged journey only), so the speed profile is the best signal
 *   there is; nothing is routed or invented here.
 * - `car` when the stretch is clearly motorised (median moving pace above what a bike holds,
 *   `CYCLE_P50_MPS.max`, and no long stretch at foot pace) and long and long-lasting enough to judge.
 * - null otherwise: a shuffle, a flight or a thin stretch stays `unknown`. A flight, a ferry and
 *   a trip come from logged entries and are never inferred here.
 *
 * Always low confidence; the leg carries `modeInferred` so the UI can say so.
 */
export function inferUnansweredMode(
  points: readonly StoredPoint[],
  rowOf: (point: StoredPoint) => SafePointRow | undefined
): { mode: "car" | "train" } | null {
  const profile = movingSteps(points, rowOf);
  if (!profile || profile.steps.length < SPEED_MIN_STEPS) return null;
  const { steps, footRunMs } = profile;
  const movingMs = steps.reduce((s, x) => s + x.ms, 0);
  const metres = steps.reduce((s, x) => s + x.mps * (x.ms / 1000), 0);
  if (movingMs < SPEED_MIN_MOVING_MS || metres < SPEED_MIN_DISTANCE_M) return null;
  const sorted = [...steps].sort((x, y) => x.mps - y.mps);
  if (quantile(sorted, movingMs, 0.85) * 3.6 >= RAIL_P85_KMH) return { mode: "train" };
  // A long unbroken stretch at foot pace means a person walked part of it: stay unknown.
  if (footRunMs > CAR_FOOT_RUN_MAX_MS) return null;
  if (quantile(sorted, movingMs, 0.5) > CYCLE_P50_MPS.max) return { mode: "car" };
  return null;
}
