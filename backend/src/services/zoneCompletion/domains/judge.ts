import { wallToInstant, type GapChoice } from "../gap";
import type { ProbeResult } from "../resolve";
import type { Candidate, Classification, Sample, ZoneCompletionException } from "../types";

/**
 * The verdicts every domain module hands out, so each module only decides WHICH one applies.
 * A verdict that is not `write` carries no proposal: nothing of it can reach the database.
 */

export type Base = Pick<
  Candidate,
  "domain" | "rowId" | "part" | "userId" | "snapshot" | "before" | "days" | "link"
>;

const NONE = { zone: null, zoneSource: null, proposal: null, candidates: [] as string[] };

/**
 * No position, an unresolved port, or a point geo-tz names no zone for: nothing the job (or the
 * account, in this card) can decide. Listed as a count; a place added later is picked up by the
 * nightly check (owner, 2026-12-13: not 155 rows to read).
 */
export const noPlace = (
  base: Base,
  exception: ZoneCompletionException = "no_place"
): Candidate => ({
  ...base,
  ...NONE,
  classification: "no_place",
  action: "report",
  exception,
  sample: null,
});

/** Catalogue vs coordinates, or the coordinates vs their neighbourhood, show different clocks. */
export const borderConflict = (
  base: Base,
  classification: Classification,
  probe: Extract<ProbeResult, { kind: "conflict" }>,
  before: string | null
): Candidate => ({
  ...base,
  ...NONE,
  classification,
  action: "ask",
  exception: "border_conflict",
  candidates: probe.candidates,
  sample: { before, after: null },
});

/** Listed in the card, never written. */
export const reported = (
  base: Base,
  classification: Classification,
  exception: ZoneCompletionException,
  zone: string | null,
  sample: Sample | null = null,
  zoneSource: Candidate["zoneSource"] = null
): Candidate => ({
  ...base,
  ...NONE,
  zone,
  zoneSource,
  classification,
  action: "report",
  exception,
  sample,
});

export type WallReading =
  | { ok: true; utc: Date | null; ambiguous: boolean }
  | { ok: false; exception: ZoneCompletionException };

const okEmpty: WallReading = { ok: true, utc: null, ambiguous: false };

/**
 * A legacy wall clock (stored as if it were UTC) read on `zone`. A clock the zone skipped is a
 * `dst_gap` (placed only by an explicit `gap` choice); a real instant already stored that the wall clock does not reproduce is a
 * `classification_conflict` — the columns contradict each other and nothing is proven.
 */
export function readWall(
  fake: Date | null,
  stored: Date | null,
  zone: string,
  gap?: GapChoice
): WallReading {
  if (!fake) {
    return stored ? { ok: false, exception: "classification_conflict" } : okEmpty;
  }
  const reading = wallToInstant(fake.toISOString().slice(0, 19), zone, gap);
  if (!reading) return { ok: false, exception: "dst_gap" };
  if (stored && stored.getTime() !== reading.utc.getTime()) {
    return { ok: false, exception: "classification_conflict" };
  }
  return { ok: true, utc: reading.utc, ambiguous: reading.ambiguous };
}

/** The first failure of several readings, or null when all hold. */
export function firstFailure(readings: readonly WallReading[]): ZoneCompletionException | null {
  for (const r of readings) if (!r.ok) return r.exception;
  return null;
}

/** `YYYY-MM-DDTHH:mm` of a fake-UTC wall clock. */
export const wallOf = (fake: Date | null): string | null =>
  fake ? fake.toISOString().slice(0, 16) : null;

/**
 * A gap answer that puts the end of a span before its start (forgejo#447): Berlin's 02:30 read
 * as 01:30Z ("later") with an end at 03:00 (01:00Z) is a stay of minus 30 minutes. Such an answer
 * is refused like an unplaced gap, so the card offers only the reading the span survives — and
 * none when neither does (abstention: no negative duration is ever written).
 */
export function gapInvertsSpan(
  gap: GapChoice | undefined,
  start: Date | null,
  end: Date | null
): boolean {
  return Boolean(gap && start && end && end.getTime() < start.getTime());
}
