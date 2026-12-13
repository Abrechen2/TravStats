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

/** Listed-only verdicts that need no answer and no mention: there is no clock to fix. */
const SILENT = new Set(["no_place", "sea_day", "no_instant", "date_only"]);

/**
 * What the card is for (owner, 2026-12-13): an entry that is past, carries a real clock time and
 * lacks what it needs. No place, no time, a day only, a sea day (the ship's clock) and everything
 * still ahead need no decision; a place added later is picked up by the nightly check.
 */
export function needsAttention(c: Candidate, today: string): boolean {
  if (c.action === "report" && c.exception && SILENT.has(c.exception)) return false;
  return !(c.days.length > 0 && c.days.every((d) => d > today));
}

/** The day "now" is for the card; a test moves it past its fixtures instead of dating them back. */
export const zoneClock = { today: (): string => new Date().toISOString().slice(0, 10) };

/** Every candidate of one account, domain by domain in a fixed order. */
export async function collectCandidates(userId: string): Promise<Candidate[]> {
  const out: Candidate[] = [];
  for (const mod of Object.values(DOMAINS)) out.push(...(await mod.candidates(userId)));
  const today = zoneClock.today();
  return out.filter((c) => needsAttention(c, today));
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
