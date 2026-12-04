import type { TimeValue } from "../shared/time/wire";

/** Business visits held back from linked trips for their author (owner, 2026-12-04). */
export type BusinessMode = "share" | "never" | "ask";

export interface BusinessHoldEntry {
  /** What release / keep-private take. */
  id: string;
  placeVisitId: string;
  /** `update`: a shared visit turned business. */
  kind: "create" | "update";
  placeName: string;
  times: { visitedAt: TimeValue | null };
}

export interface BusinessHoldTrip {
  tripId: string;
  tripName: string;
  mode: BusinessMode;
  count: number;
  updatedAt: string;
  entries: BusinessHoldEntry[];
}
