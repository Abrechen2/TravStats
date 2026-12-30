/**
 * Cruise distance orchestrator.
 *
 * Picks the most authoritative calculator for a given port pair and
 * returns a tagged ComputedLeg. Calculators are evaluated in priority
 * order — first to `accept()` wins. Haversine is always last and
 * always accepts.
 *
 *   river-osm  — both ports on the same river
 *   sea route  — the line the map draws (`seaRouteCalculator`)
 *   haversine  — the chord, when the router could not route either
 *
 * `marnetCalculator` measured a second reading of the same network and
 * handed near-chord legs to haversine while the map drew them routed; it is
 * out of the chain (see seaRouteCalculator.ts) and kept for the smoke script.
 */

import logger from "../../utils/logger";
import { haversineCalculator } from "./haversineCalculator";
import { riverCalculator, withDerivedRiverRegions } from "./riverCalculator";
import { seaRouteCalculator } from "./seaRouteCalculator";
import type { ComputedLeg, DistanceCalculator, LegContext, PortPoint } from "./types";

const calculators: DistanceCalculator[] = [
  // Order matters: highest-priority calculator first. Each is tried
  // until one accepts AND its compute() succeeds. Haversine is always
  // last and always accepts.
  riverCalculator,
  seaRouteCalculator,
  haversineCalculator,
];

export async function computeLegDistance(
  rawFrom: PortPoint,
  rawTo: PortPoint,
  context: LegContext = {}
): Promise<ComputedLeg> {
  // On a river cruise a region-less port on a known river is a river port
  // (Fengdu, Wanzhou …). Never on an ocean cruise: a region-less Rotterdam
  // would turn a sea voyage into an inland chord.
  const [from, to] =
    context.cruiseKind === "river"
      ? await withDerivedRiverRegions([rawFrom, rawTo])
      : [rawFrom, rawTo];
  for (const calc of calculators) {
    if (!calc.accepts(from, to, context)) continue;
    try {
      const result = await calc.compute(from, to);
      if (result !== null) return result;
      // Calculator accepted but post-inspection declined (e.g. marnet
      // ratio < detour threshold). Continue down the chain.
    } catch (err) {
      if (context.failOnError) throw err;
      // A calculator accepted but failed at runtime (e.g. marnet
      // route-not-found, missing data file). Log and continue to the
      // next calculator in the chain so the leg still gets a value.
      logger.warn({
        operation: "cruise_distance_calculator_failed",
        method: calc.method,
        fromPort: from.id,
        toPort: to.id,
        error: err instanceof Error ? err.message : err,
      });
    }
  }
  // Unreachable — haversine always accepts and never throws. Kept
  // defensively so a future refactor can't silently strip the fallback
  // without TS catching it.
  throw new Error("No DistanceCalculator accepted the port pair");
}

export type { ComputedLeg, DistanceMethod, Confidence, LegContext, PortPoint } from "./types";
