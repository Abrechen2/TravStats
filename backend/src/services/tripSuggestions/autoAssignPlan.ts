import { haversineKm } from "../co2Calculator";
import type { LinkableDomain, PresenceEntry } from "./types";

/**
 * Auto-assign (owner, 2026-12-11): an entry that lies entirely inside exactly ONE existing trip's
 * period and plausibly belongs to it is linked to that trip without asking. Pure rule, no I/O.
 *
 * The rule, all of it:
 * 1. The entry is linkable, still trip-less, has happened and has a known zone (a UTC-only day may
 *    be one off, so it never counts as "inside").
 * 2. Exactly one trip (not cancelled, both dates set) overlaps the entry's days at all, and the
 *    entry's days lie entirely inside that trip's own dates. Two overlapping trips = ambiguous = no.
 * 3. It is plausible there: the entry's country is already one of the trip's countries (taken from
 *    the entries linked to the trip today), OR one of its points is within `NEAR_KM` of a point of
 *    an entry linked to the trip. A trip with no linked entry offers nothing to compare: no.
 * Reference entries are those linked BEFORE this run; one run never chains on its own links.
 */
export const NEAR_KM = 300;

export interface AutoTrip {
  id: string;
  startDay: string;
  endDay: string;
  /** A member of a share group: the link propagates and the other side confirms. */
  shared: boolean;
}

export interface AutoAssignment {
  entry: PresenceEntry;
  tripId: string;
  shared: boolean;
  reason: "country" | "near";
}

const norm = (country: string | null): string | null => country?.trim().toLowerCase() || null;

function reasonFor(
  entry: PresenceEntry,
  refs: readonly PresenceEntry[]
): "country" | "near" | null {
  const country = norm(entry.country);
  if (country && refs.some((r) => norm(r.country) === country)) return "country";
  const near = entry.points.some((p) =>
    refs.some((r) => r.points.some((q) => haversineKm(p.lat, p.lon, q.lat, q.lon) <= NEAR_KM))
  );
  return near ? "near" : null;
}

export function planAutoAssign(
  entries: readonly PresenceEntry[],
  trips: readonly AutoTrip[],
  options: { sinceDay?: string } = {}
): AutoAssignment[] {
  const byTrip = new Map<string, PresenceEntry[]>();
  for (const e of entries) {
    if (e.tripId) byTrip.set(e.tripId, [...(byTrip.get(e.tripId) ?? []), e]);
  }
  const out: AutoAssignment[] = [];
  for (const entry of entries) {
    if (entry.tripId || !entry.linkable || entry.state !== "happened" || entry.zoneUnknown)
      continue;
    if (options.sinceDay && entry.endDay < options.sinceDay) continue;
    const overlapping = trips.filter(
      (t) => t.startDay <= entry.endDay && entry.startDay <= t.endDay
    );
    if (overlapping.length !== 1) continue;
    const [trip] = overlapping;
    if (entry.startDay < trip.startDay || entry.endDay > trip.endDay) continue;
    const reason = reasonFor(entry, byTrip.get(trip.id) ?? []);
    if (reason) out.push({ entry, tripId: trip.id, shared: trip.shared, reason });
  }
  return out;
}

export interface AutoAssignReport {
  total: number;
  byDomain: Partial<Record<LinkableDomain, number>>;
  /** Links into a shared trip, kept apart: they propagate and the other side must confirm. */
  shared: { total: number; byDomain: Partial<Record<LinkableDomain, number>> };
  sample: { key: string; label: string; day: string; tripId: string; reason: string }[];
  sharedSample: { key: string; label: string; day: string; tripId: string; reason: string }[];
}

export function reportOf(plan: readonly AutoAssignment[], sampleSize = 10): AutoAssignReport {
  const count = (items: readonly AutoAssignment[]) => {
    const byDomain: Partial<Record<LinkableDomain, number>> = {};
    for (const a of items) {
      const d = a.entry.domain as LinkableDomain;
      byDomain[d] = (byDomain[d] ?? 0) + 1;
    }
    return byDomain;
  };
  const row = (a: AutoAssignment) => ({
    key: a.entry.key,
    label: a.entry.label,
    day: a.entry.startDay,
    tripId: a.tripId,
    reason: a.reason,
  });
  const own = plan.filter((a) => !a.shared);
  const shared = plan.filter((a) => a.shared);
  return {
    total: own.length,
    byDomain: count(own),
    shared: { total: shared.length, byDomain: count(shared) },
    sample: own.slice(0, sampleSize).map(row),
    sharedSample: shared.slice(0, sampleSize).map(row),
  };
}
