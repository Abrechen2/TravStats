import { MAX_RAIL_VIA_STOPS, type RailViaStop } from "../../types/rail";
import { isStationComplete } from "./railFormModel";
import type { RailStationDraft } from "./RailStationField";

const NAME_MAX = 200;
const CODE_MAX = 20;

/** A picked station as a via-stop; null while it lacks a name or a position. */
export function viaStopFromStation(station: RailStationDraft): RailViaStop | null {
  if (!isStationComplete(station) || station.lat === null || station.lon === null) return null;
  const code = station.code?.trim() ?? "";
  return {
    lat: station.lat,
    lon: station.lon,
    name: station.name.trim().slice(0, NAME_MAX),
    ...(code !== "" && code.length <= CODE_MAX ? { stationCode: code } : {}),
  };
}

export const canAddViaStop = (list: readonly RailViaStop[]): boolean =>
  list.length < MAX_RAIL_VIA_STOPS;

/** The list with one stop moved by `delta` places; the same list at an edge. */
export function moveViaStop(
  list: readonly RailViaStop[],
  index: number,
  delta: -1 | 1
): RailViaStop[] {
  const target = index + delta;
  if (index < 0 || index >= list.length || target < 0 || target >= list.length) return [...list];
  const next = [...list];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}

export const removeViaStop = (list: readonly RailViaStop[], index: number): RailViaStop[] =>
  list.filter((_, i) => i !== index);
