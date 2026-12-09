import { explanation } from "../../locationEvidence/envelope";
import type { Stop } from "../legs";
import { stopTimes } from "./stops";
import type { KnownRow } from "./stopFindings";

/** The pending visit finding a longer reading of the same stop continues, or null. */
export function growable(rows: readonly KnownRow[], stop: Stop): KnownRow | null {
  if (rows.length !== 1) return null;
  const row = rows[0];
  const visit = (row.evidence as { visit?: unknown } | null)?.visit;
  // A merged finding's parts are fixed windows; growing it would leave them stale (`eventMerge.ts`).
  if (row.status !== "pending" || row.provider !== "travtrack" || !visit) return null;
  if ((row.evidence as { mergedByEvent?: unknown }).mergedByEvent) return null;
  const holds =
    stop.fromMs <= row.sourceStartAt.getTime() && stop.untilMs >= row.sourceEndAt.getTime();
  const longer =
    stop.fromMs < row.sourceStartAt.getTime() || stop.untilMs > row.sourceEndAt.getTime();
  return holds && longer ? row : null;
}

export function grownEvidence(old: unknown, stop: Stop) {
  const prior = (old ?? {}) as {
    visit?: Record<string, unknown>;
    explanation?: { params?: Record<string, number | string> };
  };
  const t = stopTimes(stop);
  const min = (ms: number) => Math.round(ms / 60_000);
  return {
    ...prior,
    visit: {
      ...prior.visit,
      durationMs: t.durationMs,
      observedMs: t.observedMs,
      inferredMs: t.inferredMs,
      gaps: stop.coverage?.gaps.length ?? 0,
    },
    explanation: explanation("stay.stop", {
      ...(prior.explanation?.params ?? {}),
      minutes: min(t.durationMs),
      observedMinutes: min(t.observedMs),
      inferredMinutes: min(t.inferredMs),
    }),
  };
}
