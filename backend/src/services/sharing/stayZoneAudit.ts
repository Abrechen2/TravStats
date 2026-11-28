import { zoneOf } from "../../shared/time/zoneOf";
import { sameOffsetDuringStay } from "./linkEquivalence";

/**
 * A stay whose stored zone is not the zone of its lodging's coordinates (link 2026-11-28: the same
 * hotel stored under Europe/Berlin on one server and Europe/Amsterdam on the other). Read by the
 * report script `scripts/report-stay-zone-mismatch.ts`; nothing here writes.
 */
export interface StayZoneRow {
  id: string;
  userId: string;
  stayZone: string | null;
  checkInAt: Date | null;
  checkOutAt: Date | null;
  checkInDate: Date | null;
  checkOutDate: Date | null;
  lodging: { name: string; lat: number | null; lon: number | null };
}

export interface StayZoneMismatch {
  id: string;
  userId: string;
  lodging: string;
  stored: string;
  fromCoordinates: string;
  /** Same offset over the stay: only the name is off, the instants are right. */
  sameOffset: boolean;
}

/** The mismatch of one stay, or null when it has no zone, no coordinates, or the right zone. */
export function stayZoneMismatch(row: StayZoneRow): StayZoneMismatch | null {
  const { stayZone, lodging } = row;
  if (!stayZone || lodging.lat === null || lodging.lon === null) return null;
  const zone = zoneOf({ lat: lodging.lat, lon: lodging.lon });
  if (!zone || zone === stayZone) return null;
  const facts = { ...row };
  return {
    id: row.id,
    userId: row.userId,
    lodging: lodging.name,
    stored: stayZone,
    fromCoordinates: zone,
    sameOffset: sameOffsetDuringStay(stayZone, zone, facts, facts),
  };
}
