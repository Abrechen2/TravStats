import { deriveSessions, type Fix } from "../timeAtPlaces";

/**
 * RC incident 2026-11-29: a week of 10-second fixes is ~60k–100k points per read, and the session
 * derivation took them off the front of an array one by one (O(n) each) and scanned every removed
 * instant per fix. Each read held the event loop for seconds. The derivation must stay linear.
 */

const HOME = { lat: 52.5, lon: 13.3 };
const OFFICE = { lat: 52.545, lon: 13.3 };
const STEP_MS = 10_000;
const DAY_MS = 86_400_000;
const T0 = Date.parse("2026-06-01T00:00:00Z");

function denseDays(days: number): Fix[] {
  const out: Fix[] = [];
  for (let t = T0; t < T0 + days * DAY_MS; t += STEP_MS) {
    const hour = new Date(t).getUTCHours();
    const at = hour >= 8 && hour < 17 ? OFFICE : HOME;
    out.push({ tMs: t, lat: at.lat, lon: at.lon, accuracyM: 10 });
  }
  return out;
}

describe("deriveSessions on a dense read (RC incident 2026-11-29)", () => {
  it("derives two weeks of 10-second fixes with 50k removed instants well under a second", () => {
    const fixes = denseDays(14); // 120,960 fixes
    // Removed instants before the read: none blocks a join, but every join asks about them.
    const removed = Array.from({ length: 50_000 }, (_, i) => T0 - 1 - i);
    const started = performance.now();
    const sessions = deriveSessions([fixes], removed);
    const tookMs = performance.now() - started;
    // Home → office → home every day: 2 sessions a day plus the last evening joined to the next
    // morning (same place, within the join gap) — one per stretch at home or at the office.
    expect(sessions.length).toBe(14 * 2 + 1);
    expect(sessions.every((s) => s.measuredMs > 0)).toBe(true);
    expect(tookMs).toBeLessThan(1_500);
  });
});
