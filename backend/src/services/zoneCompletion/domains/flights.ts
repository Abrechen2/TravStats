import { prisma, type DbTransaction } from "../../../db";
import { toLocal } from "../../../shared/time/instant";
import { catalogueZones, flightEndPlace } from "../../timeMigration/flights";
import { col, localMinute, probeZone, utcDays } from "../resolve";
import type { Candidate, Columns, DomainWriter } from "../types";

/**
 * Flights. A missing end zone comes from the airport (catalogue by IATA, then ICAO, then the
 * stored coordinates). Only an end tagged `UTC` holds a real instant, so only it gets a zone —
 * and only while its duration is a plausible flight: an import that once read a wall clock as UTC
 * (zone-audit gap 2) still carries `UTC`, and then only the fake reading flies at a believable
 * speed. `LEGACY_FAKE_UTC` (an unreliable tag: the 3b script converted some rows and kept it),
 * `DATE_ONLY` and anything unclassified are listed, never written — whether or not they lack a zone.
 * The stored instants are never touched.
 */

const SELECT = {
  id: true,
  userId: true,
  depIata: true,
  depIcao: true,
  arrIata: true,
  arrIcao: true,
  depLat: true,
  depLon: true,
  arrLat: true,
  arrLon: true,
  departureTime: true,
  arrivalTime: true,
  depTimeSemantics: true,
  arrTimeSemantics: true,
  depTimezone: true,
  arrTimezone: true,
  updatedAt: true,
} as const;

type Row = {
  id: string;
  userId: string;
  depIata: string | null;
  depIcao: string | null;
  arrIata: string | null;
  arrIcao: string | null;
  depLat: number;
  depLon: number;
  arrLat: number;
  arrLon: number;
  departureTime: Date | null;
  arrivalTime: Date | null;
  depTimeSemantics: string;
  arrTimeSemantics: string;
  depTimezone: string | null;
  arrTimezone: string | null;
  updatedAt: Date;
};

type End = "dep" | "arr";
const ZONE_FIELD = { dep: "depTimezone", arr: "arrTimezone" } as const;

function snapshotOf(r: Row): Columns {
  return {
    departureTime: col(r.departureTime),
    arrivalTime: col(r.arrivalTime),
    depTimeSemantics: r.depTimeSemantics,
    arrTimeSemantics: r.arrTimeSemantics,
    depTimezone: r.depTimezone,
    arrTimezone: r.arrTimezone,
    depIata: r.depIata,
    depIcao: r.depIcao,
    arrIata: r.arrIata,
    arrIcao: r.arrIcao,
    depLat: r.depLat,
    depLon: r.depLon,
    arrLat: r.arrLat,
    arrLon: r.arrLon,
    updatedAt: col(r.updatedAt),
  };
}

const EARTH_KM = 6371;
function greatCircleKm(r: Row): number | null {
  const pts = [r.depLat, r.depLon, r.arrLat, r.arrLon];
  if ((r.depLat === 0 && r.depLon === 0) || (r.arrLat === 0 && r.arrLon === 0)) return null;
  if (!pts.every(Number.isFinite)) return null;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(r.arrLat - r.depLat);
  const dLon = rad(r.arrLon - r.depLon);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(r.depLat)) * Math.cos(rad(r.arrLat)) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_KM * Math.asin(Math.sqrt(a));
}

/** Block time a flight of this length can take: 250 to 1000 km/h plus up to 90 minutes on the ground. */
function plausibleHours(km: number, hours: number): boolean {
  return hours > 0 && hours >= km / 1000 && hours <= km / 250 + 1.5;
}

const offsetMinutes = (offset: string): number => {
  const sign = offset.startsWith("-") ? -1 : 1;
  const [h, m] = offset.slice(1).split(":").map(Number);
  return sign * (h * 60 + m);
};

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
  otherZone: string | null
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
  const probe = probeZone(place, time ? [time] : []);
  const catalogueReading = localMinute(time, place.catalogueZone);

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
      action: "ask",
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
  const out: Candidate[] = [];
  for (const r of rows) {
    for (const end of ["dep", "arr"] as const) {
      const other = zoneOfEnd(r, end === "dep" ? "arr" : "dep", catalogue);
      const c = endCandidate(r, end, catalogue, other);
      if (c) out.push(c);
    }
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
    const field = ZONE_FIELD[part as End];
    // share-exempt: zone completion runs per account; each copy's owner confirms their own rows
    return tx.flight
      .updateMany({ where: { id: rowId, [field]: null }, data: { [field]: values[field] } })
      .then((r) => r.count);
  },
  restore(tx: DbTransaction, rowId: string, part: string, before: Columns, zone: string) {
    const field = ZONE_FIELD[part as End];
    // share-exempt: zone completion undo, the account's own rows only
    return tx.flight
      .updateMany({ where: { id: rowId, [field]: zone }, data: { [field]: before[field] } })
      .then((r) => r.count);
  },
};
