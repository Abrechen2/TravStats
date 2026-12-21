import { wallToInstant } from "./gap";
import { toLocal } from "../../shared/time/instant";
import type { Columns } from "./types";

// UTC answers only change the semantics tag. A partially tagged flight also keeps
// one original end, so compare the merged instants, never just the patch.
export function flightSpan(before: Columns, patch: Columns) {
  const values = { ...before, ...patch };
  const time = (v: unknown) => (typeof v === "string" ? Date.parse(v) : null);
  const dep = time(values.departureTime);
  const arr = time(values.arrivalTime);
  const duration = dep === null || arr === null ? null : arr - dep;
  return { dep, arr, invalid: duration !== null && (!Number.isFinite(duration) || duration < 0) };
}

export function flightPreview(before: Columns, patch: Columns, zones: unknown) {
  const { dep, arr, invalid } = flightSpan(before, patch);
  if (invalid || dep === null || arr === null || !zones || typeof zones !== "object")
    return undefined;
  const z = zones as Record<string, unknown>;
  if (typeof z.dep !== "string" || typeof z.arr !== "string") return undefined;
  const local = (ms: number, zone: string) => {
    const { local, offset } = toLocal(new Date(ms), zone);
    return local.slice(0, 16).replace("T", " ") + " (UTC" + offset + ")";
  };
  return {
    departure: local(dep, z.dep),
    arrival: local(arr, z.arr),
    minutes: Math.round((arr - dep) / 60000),
  };
}

// In 2.9.0, an empty list of local readings was always described as a DST gap.
// Recheck the tagged clocks on saved previews without changing signed choices.
export function flightEvidence(before: Columns, evidence: Record<string, unknown> | null) {
  if (evidence?.basis !== "gap") return evidence;
  const zones = evidence.zones as Record<string, unknown> | undefined;
  for (const [end, time] of [
    ["dep", "departureTime"],
    ["arr", "arrivalTime"],
  ] as const) {
    if (before[end + "TimeSemantics"] !== "LEGACY_FAKE_UTC") continue;
    const at = before[time];
    const zone = zones?.[end];
    if (typeof at !== "string" || typeof zone !== "string" || !wallToInstant(at.slice(0, 19), zone))
      return evidence;
  }
  return { ...evidence, basis: "reversed", wallGap: false };
}
