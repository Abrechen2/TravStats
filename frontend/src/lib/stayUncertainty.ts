/**
 * The uncertainty codes a stay finding can carry (the server's `evidence.uncertainties`).
 * Every one has a DE and an EN line in `trips:dawarichStays.uncertainty.*`; a code the client
 * does not know yet is shown as the generic "unknown" line, never as a raw key (owner, 2026-11-29:
 * a stop card printed "stays, uncertainly, stop, infrared" - the missing key `stopInferred`).
 */
export const STAY_UNCERTAINTY_CODES = [
  "staleMapData",
  "partialMapData",
  "visitAmbiguous",
  "overlappingMarkets",
  "boundaryTolerance",
  "briefExcursion",
  "speedUnknown",
  "tripIncomplete",
  "sourceUnknown",
  "accuracyUnknown",
  "signalGaps",
  "outliersIgnored",
  "truncated",
  "tripAmbiguous",
  "placeAmbiguous",
  "stopInferred",
] as const;

const KNOWN = new Set<string>(STAY_UNCERTAINTY_CODES);

/** The locale key segment for a code: itself when known, `unknown` otherwise. */
export function uncertaintyKey(code: string): string {
  return KNOWN.has(code) ? code : "unknown";
}
