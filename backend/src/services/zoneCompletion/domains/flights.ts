import { prisma, type DbTransaction } from "../../../db";
import { toLocal } from "../../../shared/time/instant";
import { catalogueZones, flightEndPlace } from "../../timeMigration/flights";
import { offsetMinutes } from "../gap";
import { forcedProbe, withOptions } from "../options";
import { localMinute, probeZone, utcDays } from "../resolve";
import type { Candidate, Columns, DomainWriter, JudgeOpts } from "../types";
import { SELECT, ZONE_FIELD, greatCircleKm, plausibleHours, snapshotOf } from "./flightShared";
import type { End, Row } from "./flightShared";
import { legacyDocumentClocks } from "./legacyDocumentClocks";
import { legacyDocuments, legacySiblings } from "./legacyDocuments";
import {
  LEGACY,
  LEGACY_PART,
  batchKeyOf,
  batchVerdicts,
  legacyFlightCandidate,
} from "./legacyFlights";
import { applyLegacy, restoreLegacy } from "./legacyWriter";

/**
 * Flights. A missing end zone comes from the airport (catalogue by IATA, then ICAO, then the
 * stored coordinates). Only an end tagged `UTC` holds a real instant, so only it gets a zone —
 * and only while its duration is a plausible flight: an import that once read a wall clock as UTC
 * (zone-audit gap 2) still carries `UTC`, and then only the fake reading flies at a believable
 * speed. `DATE_ONLY` and anything unclassified are listed, never written — whether or not they
 * lack a zone. A `LEGACY_FAKE_UTC` flight (an unreliable tag: the 3b script converted some rows and
 * kept it) is reviewed per flight instead (`legacyFlights.ts`); only the account's pick writes it.
 */

/**
 * True when the instant reading of a `UTC` flight is implausible and the wall-clock reading is
 * plausible: the row was misclassified, and a zone would move its clock. Needs both times, both
 * zones and a distance; anything less proves nothing either way (false).
 */
export function readsAsWallClock(r: Row, depZone: string, arrZone: string): boolean {
  if (!r.departureTime || !r.arrivalTime) return false;
  const km = greatCircleKm(r);
  if (km === null || km < 50) return false;
  const realHours = (r.arrivalTime.getTime() - r.departureTime.getTime()) / 3_600_000;
  const shift =
    offsetMinutes(toLocal(r.arrivalTime, arrZone).offset) -
    offsetMinutes(toLocal(r.departureTime, depZone).offset);
  if (shift === 0) return false;
  const wallHours = realHours - shift / 60;
  return !plausibleHours(km, realHours) && plausibleHours(km, wallHours);
}

function endCandidate(
  r: Row,
  end: End,
  catalogue: Map<string, string>,
  otherZone: string | null,
  opts: JudgeOpts = {}
): Candidate | null {
  const stored = end === "dep" ? r.depTimezone : r.arrTimezone;
  const time = end === "dep" ? r.departureTime : r.arrivalTime;
  const semantics = end === "dep" ? r.depTimeSemantics : r.arrTimeSemantics;
  const field = ZONE_FIELD[end];
  const base = {
    domain: "flights" as const,
    rowId: r.id,
    part: end,
    userId: r.userId,
    snapshot: snapshotOf(r),
    before: { [field]: stored },
    days: utcDays([r.departureTime, r.arrivalTime]),
    link: `/flights/${r.id}`,
    candidates: [] as string[],
  };
  const place = flightEndPlace(r, end, catalogue);
  const probe = forcedProbe(opts) ?? probeZone(place, time ? [time] : []);
  const catalogueReading = localMinute(time, place.catalogueZone);

  // The per-flight legacy review covers this end.
  if (semantics === LEGACY && time) return null;
  if (semantics !== "UTC" && time) {
    const exception =
      semantics === "LEGACY_FAKE_UTC"
        ? ("legacy_fake_utc" as const)
        : semantics === "DATE_ONLY"
          ? ("date_only" as const)
          : ("semantics_unknown" as const);
    const classification =
      semantics === "LEGACY_FAKE_UTC"
        ? ("legacy_fake_utc" as const)
        : semantics === "DATE_ONLY"
          ? ("date_only" as const)
          : ("unknown" as const);
    return {
      ...base,
      classification,
      action: "report",
      exception,
      zone: stored ?? (probe.kind === "zone" ? probe.zone : null),
      zoneSource: null,
      proposal: null,
      sample: null,
    };
  }
  if (stored) return null;
  if (probe.kind === "none") {
    return {
      ...base,
      classification: "no_place",
      action: "report",
      exception: "no_place",
      zone: null,
      zoneSource: null,
      proposal: null,
      sample: null,
    };
  }
  if (probe.kind === "conflict") {
    return {
      ...base,
      classification: time ? "real_instant" : "no_time",
      action: "ask",
      exception: "border_conflict",
      zone: null,
      zoneSource: null,
      candidates: probe.candidates,
      proposal: null,
      sample: { before: catalogueReading, after: null },
    };
  }
  const zone = probe.zone;
  const sample = { before: catalogueReading, after: localMinute(time, zone) };
  const depZone = end === "dep" ? zone : otherZone;
  const arrZone = end === "arr" ? zone : otherZone;
  if (time && depZone && arrZone && readsAsWallClock(r, depZone, arrZone)) {
    return {
      ...base,
      classification: "unknown",
      action: "report",
      exception: "classification_conflict",
      zone,
      zoneSource: probe.source,
      proposal: null,
      sample,
    };
  }
  return {
    ...base,
    classification: time ? "real_instant" : "no_time",
    action: "write",
    exception: null,
    zone,
    zoneSource: probe.source,
    proposal: { [field]: zone },
    sample,
  };
}

/** The other end's zone as the plausibility check reads it: stored, else resolved. */
function zoneOfEnd(r: Row, end: End, catalogue: Map<string, string>): string | null {
  const stored = end === "dep" ? r.depTimezone : r.arrTimezone;
  if (stored) return stored;
  const probe = probeZone(flightEndPlace(r, end, catalogue));
  return probe.kind === "zone" ? probe.zone : null;
}

export async function flightCandidates(userId: string): Promise<Candidate[]> {
  const rows: Row[] = await prisma.flight.findMany({
    where: {
      userId,
      OR: [
        { depTimezone: null },
        { arrTimezone: null },
        { depTimeSemantics: { not: "UTC" } },
        { arrTimeSemantics: { not: "UTC" } },
      ],
    },
    select: SELECT,
    orderBy: { id: "asc" },
  });
  const catalogue = await catalogueZones(rows);
  const legacyRows = rows.filter(
    (r) => r.depTimeSemantics === LEGACY || r.arrTimeSemantics === LEGACY
  );
  const documents = await legacyDocuments(userId, legacyRows);
  const siblings = await legacySiblings(userId, legacyRows);
  const batches = batchVerdicts(legacyRows, catalogue);
  const clocks = await legacyDocumentClocks(userId, legacyRows);
  const out: Candidate[] = [];
  for (const r of rows) {
    for (const end of ["dep", "arr"] as const) {
      const other = zoneOfEnd(r, end === "dep" ? "arr" : "dep", catalogue);
      const c = await withOptions((o) => endCandidate(r, end, catalogue, other, o));
      if (c) out.push(c);
    }
    const legacy = legacyFlightCandidate(
      r,
      catalogue,
      documents.get(r.id) ?? [],
      siblings.get(r.id) ?? [],
      batches.get(batchKeyOf(r)) ?? null,
      clocks.get(r.id) ?? []
    );
    if (legacy) out.push(legacy);
  }
  return out;
}

export const flightWriter: DomainWriter = {
  marksDaysItself: false,
  async snapshot(tx: DbTransaction, rowId: string) {
    const r = await tx.flight.findUnique({ where: { id: rowId }, select: SELECT });
    return r ? snapshotOf(r) : null;
  },
  apply(tx: DbTransaction, rowId: string, part: string, values: Columns) {
    if (part === LEGACY_PART) return applyLegacy(tx, rowId, values);
    const field = ZONE_FIELD[part as End];
    // share-exempt: zone completion runs per account; each copy's owner confirms their own rows
    return tx.flight
      .updateMany({ where: { id: rowId, [field]: null }, data: { [field]: values[field] } })
      .then((r) => r.count);
  },
  restore(tx: DbTransaction, rowId: string, part: string, before: Columns, zone: string) {
    if (part === LEGACY_PART) return restoreLegacy(tx, rowId, before);
    const field = ZONE_FIELD[part as End];
    // share-exempt: zone completion undo, the account's own rows only
    return tx.flight
      .updateMany({ where: { id: rowId, [field]: zone }, data: { [field]: before[field] } })
      .then((r) => r.count);
  },
};
