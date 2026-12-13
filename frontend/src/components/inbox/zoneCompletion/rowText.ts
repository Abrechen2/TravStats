import type { FlightRoute, LegacyEvidence, ZoneCardRow } from "../../../lib/api/zoneCompletion";

/** `LH2192 · MUC → BRE`: what a flight is recognised by; empty for rows that carry no route. */
export function routeText(route: FlightRoute | undefined): string {
  if (!route) return "";
  const end = (e: FlightRoute["dep"]): string => e.iata ?? e.name ?? "?";
  return [route.flightNumber, `${end(route.dep)} → ${end(route.arr)}`].filter(Boolean).join(" · ");
}

/** The legacy evidence of a row, when it has any. */
export const legacyOf = (r: ZoneCardRow): LegacyEvidence | null =>
  r.evidence && "route" in r.evidence ? (r.evidence as unknown as LegacyEvidence) : null;

/** The local departure the row's default answer shows (what stays on the flight list). */
export function shownDeparture(e: LegacyEvidence, fallback: string | null): string {
  const reading = e.defaultKey === "reading:utc" ? e.utc : (e.wall ?? e.utc);
  return (reading?.dep ?? fallback ?? "–").replace("T", " ");
}
