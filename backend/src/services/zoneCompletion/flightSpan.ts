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
