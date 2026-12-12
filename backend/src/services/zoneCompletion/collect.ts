import { readFileSync } from "fs";
import path from "path";

import { cruiseCandidates, cruiseWriter } from "./domains/cruises";
import { cruiseStopCandidates, cruiseStopWriter } from "./domains/cruiseStops";
import { flightCandidates, flightWriter } from "./domains/flights";
import { placeVisitCandidates, placeVisitWriter } from "./domains/placeVisits";
import { stayCandidates, stayWriter } from "./domains/stays";
import { tripStopCandidates, tripStopWriter } from "./domains/tripStops";
import type { Candidate, DomainWriter, ZoneCompletionDomain } from "./types";

/** One domain of the zone completion: how its rows are judged and how they are written back. */
interface DomainModule {
  candidates(userId: string): Promise<Candidate[]>;
  writer: DomainWriter;
}

export const DOMAINS: Record<ZoneCompletionDomain, DomainModule> = {
  flights: { candidates: flightCandidates, writer: flightWriter },
  lodging_stays: { candidates: stayCandidates, writer: stayWriter },
  place_visits: { candidates: placeVisitCandidates, writer: placeVisitWriter },
  cruise_stops: { candidates: cruiseStopCandidates, writer: cruiseStopWriter },
  cruises: { candidates: cruiseCandidates, writer: cruiseWriter },
  trip_stops: { candidates: tripStopCandidates, writer: tripStopWriter },
};

export function writerOf(domain: string): DomainWriter {
  const mod = DOMAINS[domain as ZoneCompletionDomain];
  if (!mod) throw new Error(`zone completion: unknown domain ${domain}`);
  return mod.writer;
}

/** Every candidate of one account, domain by domain in a fixed order. */
export async function collectCandidates(userId: string): Promise<Candidate[]> {
  const out: Candidate[] = [];
  for (const mod of Object.values(DOMAINS)) out.push(...(await mod.candidates(userId)));
  return out;
}

let geoTzVersion: string | null | undefined;

/** The resolver as the run records it: which lookup named the zones, and from what data. */
export function resolverVersion(): string {
  if (geoTzVersion === undefined) {
    try {
      const pkg = path.join(path.dirname(require.resolve("geo-tz")), "..", "package.json");
      geoTzVersion =
        (JSON.parse(readFileSync(pkg, "utf-8")) as { version?: string }).version ?? null;
    } catch {
      geoTzVersion = null;
    }
  }
  return `zoneOf/geo-tz@${geoTzVersion ?? "unknown"}`;
}

/** The IANA tzdata release of this runtime (what every zone's offsets came from). */
export const tzdataVersion = (): string | null => process.versions.tz ?? null;
