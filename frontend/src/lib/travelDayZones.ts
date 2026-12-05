import type { TravTrackDay, DayWindow } from "./api/travtrack";

/**
 * Which zone's clock a moment of a travel-local day is read on (ADR 0004).
 * A day no longer has ONE zone: the date's windows each carry the zone they were
 * cut in, and `zoneChanges` mark where it changed inside a window. A row at 09:00
 * after a flight must not be worded on the clock of the departure city.
 *
 * Falls back to the day's `zone` when the server sends neither (an older server),
 * so the display is today's.
 */
export type ZoneAt = (ms: number) => string;

export function zoneAtOf(day: Pick<TravTrackDay, "zone" | "windows" | "zoneChanges">): ZoneAt {
  const windows = day.windows ?? [];
  const changes = (day.zoneChanges ?? [])
    .map((c) => ({ ms: Date.parse(c.at), to: c.to }))
    .filter((c) => Number.isFinite(c.ms))
    .sort((a, b) => a.ms - b.ms);
  if (windows.length === 0 && changes.length === 0) return () => day.zone;
  const spans = windows
    .map((w) => ({ from: Date.parse(w.fromAt), until: Date.parse(w.untilAt), zone: w.zone }))
    .sort((a, b) => a.from - b.from);
  return (ms) => {
    // The window holding the moment; a moment outside every window (the day's coverage can
    // run to its edge) takes the nearest one before it, else the first.
    let base = spans[0]?.zone ?? day.zone;
    let baseFrom = Number.NEGATIVE_INFINITY;
    for (const s of spans) {
      if (s.from <= ms) {
        base = s.zone;
        baseFrom = s.from;
      }
    }
    let zone = base;
    for (const c of changes) if (c.ms <= ms && c.ms >= baseFrom) zone = c.to;
    return zone;
  };
}

/** A zone, or a function giving the zone per moment — what a clock helper accepts. */
export type ZoneOrAt = string | ZoneAt;

export function resolveZone(zone: ZoneOrAt, ms: number): string {
  return typeof zone === "function" ? zone(ms) : zone;
}

/** The date was skipped: the server answers a day with no window at all (date-line crossing). */
export function isSkippedDay(day: Pick<TravTrackDay, "windows">): boolean {
  return Array.isArray(day.windows) && day.windows.length === 0;
}

export type { DayWindow };
