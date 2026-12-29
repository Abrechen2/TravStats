import { formatLocalClock, formatLocalDate } from "../../../lib/format";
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
  return localStamp(reading?.dep ?? fallback);
}

const LOCAL_STAMP = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2})(?::\d{2})?)?$/;

/**
 * A stored wall-clock stamp (`2023-08-24T05:00`) in the account's date and clock format. It is a
 * place's own clock, so nothing shifts it by a zone; anything that is not that shape (an
 * instant with Z or an offset) is shown as it is rather than guessed at.
 */
export function localStamp(value: string | null | undefined): string {
  if (!value) return "–";
  const m = LOCAL_STAMP.exec(value);
  if (!m) return value;
  const day = formatLocalDate(m[1]);
  return m[2] ? `${day} ${formatLocalClock(m[2])}` : day;
}
