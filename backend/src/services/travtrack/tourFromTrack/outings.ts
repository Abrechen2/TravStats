import { haversineKm } from "../../../shared/geo/haversine";
import type { ZoneCircle } from "../classify";

/**
 * "Tour aus Track" (spec 2026-12-03-tour-from-track): where a ride on a
 * recorded day began and ended. Pure — `suggest.ts` reads the privacy-safe
 * fixes, the stops and the confirmed residence, this answers the span the
 * dialog is pre-filled with. Nothing here writes, and nothing here is ever a
 * visit: the answer is two instants for the user to confirm or move.
 *
 * Home is a circle around the confirmed residence, `homeKm` wide (smaller than
 * `AWAY_KM`: a ride is a same-day round trip, not a trip away). A privacy zone
 * that covers the residence hides every fix inside it, so the circle grows to
 * the zone's edge plus `homeKm`: the first fix the cut leaves is then still
 * "at home", and the leave is read from it (the line starts at the zone edge).
 */

export const OUTING_DEFAULTS = {
  /** A fix this close to the residence (beyond any zone around it) is at home. */
  homeKm: 1.5,
  /** An outing must reach this far from home: a walk round the block is no tour. */
  minAwayKm: 5,
  /** And last this long, leave to return. */
  minMs: 30 * 60_000,
} as const;

export type Fix = { t: number; lat: number; lon: number };
export type Home = { lat: number; lon: number };
export type Outing = { fromMs: number; untilMs: number; farthestKm: number };
export type SpanSource = "home" | "standstill" | "day";
export type PrefillSpan = { fromMs: number; untilMs: number; source: SpanSource };
export type StandstillStop = { fromMs: number; untilMs: number; dismissed?: true };

/**
 * The radius home is read with: `homeKm`, or a privacy zone's far edge plus
 * `homeKm` when a zone covers the residence. `cut` says a zone did, so the
 * dialog can say that the first and last kilometres are not drawn.
 */
export function homeCircle(
  home: Home,
  circles: readonly ZoneCircle[],
  homeKm: number = OUTING_DEFAULTS.homeKm
): { radiusKm: number; cut: boolean } {
  let radiusKm = homeKm;
  let cut = false;
  for (const c of circles) {
    const centreKm = haversineKm(home, c);
    if (centreKm * 1000 > c.radiusM) continue;
    cut = true;
    radiusKm = Math.max(radiusKm, centreKm + c.radiusM / 1000 + homeKm);
  }
  return { radiusKm, cut };
}

const byTime = (fixes: readonly Fix[]) => [...fixes].sort((a, b) => a.t - b.t);

/**
 * Every outing among the fixes: the last fix at home before leaving, to the
 * first fix at home after coming back. A day that starts away (the ride began
 * elsewhere) or ends away (not back yet) has no outing on that side: the
 * caller falls back to the standstills.
 */
export function findOutings(
  fixes: readonly Fix[],
  home: Home,
  radiusKm: number,
  options: Partial<Pick<typeof OUTING_DEFAULTS, "minAwayKm" | "minMs">> = {}
): Outing[] {
  const o = { ...OUTING_DEFAULTS, ...options };
  const out: Outing[] = [];
  let lastHome: number | null = null;
  let open: { fromMs: number; farthestKm: number } | null = null;
  for (const f of byTime(fixes)) {
    const km = haversineKm(home, f);
    if (km <= radiusKm) {
      if (open && f.t - open.fromMs >= o.minMs && open.farthestKm >= o.minAwayKm) {
        out.push({ fromMs: open.fromMs, untilMs: f.t, farthestKm: open.farthestKm });
      }
      open = null;
      lastHome = f.t;
    } else if (open) {
      open.farthestKm = Math.max(open.farthestKm, km);
    } else if (lastHome !== null) {
      open = { fromMs: lastHome, farthestKm: km };
    }
  }
  return out;
}

/**
 * The ride that left home and had not come back by the last fix: the last fix
 * at home before leaving, once it got `minAwayKm` away. Null when the fixes
 * end at home, or never leave it (a day that starts away has no home to leave).
 */
export function openLeave(
  fixes: readonly Fix[],
  home: Home,
  radiusKm: number,
  minAwayKm: number = OUTING_DEFAULTS.minAwayKm
): { fromMs: number; farthestKm: number } | null {
  let lastHome: number | null = null;
  let open: { fromMs: number; farthestKm: number } | null = null;
  for (const f of byTime(fixes)) {
    const km = haversineKm(home, f);
    if (km <= radiusKm) {
      open = null;
      lastHome = f.t;
    } else if (open) {
      open.farthestKm = Math.max(open.farthestKm, km);
    } else if (lastHome !== null) {
      open = { fromMs: lastHome, farthestKm: km };
    }
  }
  return open && open.farthestKm >= minAwayKm ? open : null;
}

/** The first fix at home after `fromMs` that follows a fix away: "bis nach Hause". */
export function homeReturnAfter(
  fixes: readonly Fix[],
  home: Home,
  radiusKm: number,
  fromMs: number
): number | null {
  let away = false;
  for (const f of byTime(fixes)) {
    if (f.t < fromMs) continue;
    const atHome = haversineKm(home, f) <= radiusKm;
    if (!atHome) away = true;
    else if (away) return f.t;
  }
  return null;
}

/**
 * No outing from home: the ride lies between the two longest standstills
 * (the night before and the night after, a hotel or a friend's house). With
 * one standstill, the longer side of it; with none, the whole recording.
 */
export function standstillSpan(
  fixes: readonly Fix[],
  stops: readonly StandstillStop[],
  aroundMs: number | null = null
): PrefillSpan | null {
  if (fixes.length === 0) return null;
  const sorted = byTime(fixes);
  const first = sorted[0].t;
  const last = sorted[sorted.length - 1].t;
  const kept = stops
    .filter((s) => !s.dismissed && s.untilMs > s.fromMs)
    .sort((a, b) => b.untilMs - b.fromMs - (a.untilMs - a.fromMs));
  if (kept.length === 0) return { fromMs: first, untilMs: last, source: "day" };
  if (kept.length >= 2) {
    const [a, b] = [kept[0], kept[1]].sort((x, y) => x.fromMs - y.fromMs);
    if (b.fromMs > a.untilMs) return { fromMs: a.untilMs, untilMs: b.fromMs, source: "standstill" };
  }
  const s = kept[0];
  const before = { fromMs: first, untilMs: s.fromMs };
  const after = { fromMs: s.untilMs, untilMs: last };
  const holds = (x: { fromMs: number; untilMs: number }) =>
    aroundMs !== null && x.fromMs <= aroundMs && aroundMs <= x.untilMs;
  const pick = holds(before)
    ? before
    : holds(after)
      ? after
      : before.untilMs - before.fromMs > after.untilMs - after.fromMs
        ? before
        : after;
  if (pick.untilMs <= pick.fromMs) return { fromMs: first, untilMs: last, source: "day" };
  return { ...pick, source: "standstill" };
}

/**
 * The span the dialog opens with: the outing from home that holds `aroundMs`
 * (the stop or leg the user started from), else the longest outing, else the
 * standstill fallback.
 */
export function prefillSpan(
  fixes: readonly Fix[],
  stops: readonly StandstillStop[],
  home: { at: Home; radiusKm: number } | null,
  aroundMs: number | null = null
): PrefillSpan | null {
  const outings = home ? findOutings(fixes, home.at, home.radiusKm) : [];
  if (outings.length > 0) {
    const held =
      aroundMs === null
        ? undefined
        : outings.find((o) => o.fromMs <= aroundMs && aroundMs <= o.untilMs);
    const pick =
      held ??
      outings.reduce((best, o) => (o.untilMs - o.fromMs > best.untilMs - best.fromMs ? o : best));
    return { fromMs: pick.fromMs, untilMs: pick.untilMs, source: "home" };
  }
  return standstillSpan(fixes, stops, aroundMs);
}
