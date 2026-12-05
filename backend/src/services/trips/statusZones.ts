/**
 * The zones a trip's status bounds read each entry in (ADR 0004 §6, rule 5): a day begins in the
 * zone of the entry that names it, and the three callers of `tripStatusBounds` (the recompute,
 * the hourly sweep, a new trip's own dates) must hand it the same ones or a stored status would
 * flip with whoever asked last.
 */

type StopZone = {
  stopZone: string | null;
  stopDate: Date | null;
  date: Date | null;
  isAtSea: boolean;
};

/** The `select` the status paths add to a cruise to read its end zones. */
export const CRUISE_ZONE_SELECT = {
  stops: { select: { stopZone: true, stopDate: true, date: true, isAtSea: true } },
} as const;

/** The zone of a cruise's first and last port of call; null where a port names none. */
export function cruiseEndZones(stops: readonly StopZone[]): {
  startZone: string | null;
  endZone: string | null;
} {
  // The endpoints first, THEN their zones: an unknown first port must not borrow an interior one's.
  const ports = stops
    .filter((s) => !s.isAtSea)
    .map((s) => ({ zone: s.stopZone, at: (s.stopDate ?? s.date)?.getTime() ?? 0 }))
    .sort((a, b) => a.at - b.at);
  return {
    startZone: ports[0]?.zone ?? null,
    endZone: ports[ports.length - 1]?.zone ?? null,
  };
}
