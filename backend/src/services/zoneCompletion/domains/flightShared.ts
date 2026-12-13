import { col } from "../resolve";
import type { Columns } from "../types";

/** The flight row as the zone completion reads it, shared by the zone and the legacy-tag review. */

export const SELECT = {
  id: true,
  userId: true,
  flightNumber: true,
  dataSource: true,
  createdAt: true,
  timeUnconfirmed: true,
  depName: true,
  arrName: true,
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

export type Row = {
  id: string;
  userId: string;
  flightNumber: string | null;
  dataSource: string | null;
  createdAt: Date;
  timeUnconfirmed: boolean;
  depName: string | null;
  arrName: string | null;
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

export type End = "dep" | "arr";
export const ZONE_FIELD = { dep: "depTimezone", arr: "arrTimezone" } as const;

export function snapshotOf(r: Row): Columns {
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
export function greatCircleKm(r: Row): number | null {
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
export function plausibleHours(km: number, hours: number): boolean {
  return hours > 0 && hours >= km / 1000 && hours <= km / 250 + 1.5;
}
