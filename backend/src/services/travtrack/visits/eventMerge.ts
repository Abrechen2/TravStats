/**
 * Two stays at one place, one calendar event over both (owner decision 2026-12-09; prod: a
 * business park, 09:00-09:49 and 11:57-13:13, the phone silent in between, one event
 * 08:30-13:30). Offered as two visits it reads as two visits to the same door; the event says it
 * was one stay with a hole in the recording.
 *
 * Run after a day's stops were handled, on the findings those stops made. When at least two
 * open findings of the day name the SAME event (`evidence.calendar.uidHash`), sit within the stay
 * radius, the event spans all of them, and no fix between two neighbours (nor a fix the privacy
 * cut removed) leaves the area, they are replaced by ONE finding spanning them:
 *   - the parts become `superseded` — the status a venue finding already gives its fragments —
 *     and stay readable through `evidence.visit.parts`;
 *   - the silence between them is `inferredMs`, i.e. assumed (dashed), never observed;
 *   - rejecting the merged finding hands the parts back (`rejectStay`), and its row stays, so
 *     the same answer is not offered again;
 *   - accepting it makes one visit and links the parts to it (`applyStayAcceptance`).
 * Nothing is invented: no fix is added for the gap, the parts keep their own windows.
 */
import { prisma, type DbTransaction } from "../../../db";
import { RADIUS_METERS, meters } from "../../dawarich/stays/detect";
import { explanation } from "../../locationEvidence/envelope";
import { visitEvidenceKey } from "../../locationEvidence/key";
import { STAY_ALGORITHM } from "../../locationEvidence/types";
import type { SafeSpan } from "../readSafe";
import { publish, type Published } from "./publish";

/** What of a finding the merge reads and copies. */
type Part = {
  id: string;
  sourceStartAt: Date;
  sourceEndAt: Date;
  sourceLat: number;
  sourceLon: number;
  lat: number;
  lon: number;
  zone: string;
  placeId: string | null;
  tripId: string | null;
  name: string | null;
  evidence: Record<string, unknown>;
};

type VisitPart = { observedMs?: number; durationMs?: number; gaps?: number };
type CalendarPart = { uidHash?: string; start?: string; end?: string; allDay?: boolean };

const calendarOf = (p: Part): CalendarPart | null => {
  const c = p.evidence.calendar as CalendarPart | undefined;
  return c && typeof c.uidHash === "string" ? c : null;
};
const visitOf = (p: Part) => p.evidence.visit as (VisitPart & { parts?: unknown }) | undefined;

const eventSpansAll = (c: CalendarPart, parts: readonly Part[]): boolean => {
  if (c.allDay || !c.start || !c.end) return false;
  const [from, until] = [Date.parse(c.start), Date.parse(c.end)];
  return (
    Number.isFinite(from) &&
    Number.isFinite(until) &&
    parts.every((p) => from < p.sourceEndAt.getTime() && until > p.sourceStartAt.getTime())
  );
};

/** True when a fix of the silence between two instants is outside the radius, or one was cut out. */
export function gapLeavesArea(
  read: Pick<SafeSpan, "segments" | "removedAtMs">,
  here: { lat: number; lon: number },
  t0: number,
  t1: number
): boolean {
  if ((read.removedAtMs ?? []).some((t) => t > t0 && t < t1)) return true;
  return read.segments.some((seg) =>
    seg.some(([t, lat, lon]) => t > t0 && t < t1 && meters(here, { lat, lon }) > RADIUS_METERS * 2)
  );
}

const leavesArea = (read: Pick<SafeSpan, "segments" | "removedAtMs">, from: Part, to: Part) =>
  gapLeavesArea(
    read,
    { lat: from.sourceLat, lon: from.sourceLon },
    from.sourceEndAt.getTime(),
    to.sourceStartAt.getTime()
  );

/** Consecutive parts that may become one: same event, same place, nothing leaves the area. */
export function mergeGroups(
  parts: readonly Part[],
  read: Pick<SafeSpan, "segments" | "removedAtMs">
): Part[][] {
  const groups: Part[][] = [];
  const byEvent = new Map<string, Part[]>();
  for (const p of parts) {
    const uid = calendarOf(p)?.uidHash;
    if (uid) byEvent.set(uid, [...(byEvent.get(uid) ?? []), p]);
  }
  for (const list of byEvent.values()) {
    const sorted = [...list].sort((a, b) => a.sourceStartAt.getTime() - b.sourceStartAt.getTime());
    let run: Part[] = [];
    for (const p of sorted) {
      const last = run[run.length - 1];
      const joins =
        last &&
        meters(
          { lat: run[0].sourceLat, lon: run[0].sourceLon },
          { lat: p.sourceLat, lon: p.sourceLon }
        ) <= RADIUS_METERS &&
        // The same venue, not merely the same door: another name or place is another visit.
        p.name === run[0].name &&
        p.placeId === run[0].placeId &&
        !leavesArea(read, last, p);
      if (!joins && run.length > 1) groups.push(run);
      run = joins ? [...run, p] : [p];
    }
    if (run.length > 1) groups.push(run);
  }
  return groups.filter((g) => {
    const c = calendarOf(g[0]);
    return c !== null && eventSpansAll(c, g);
  });
}

function mergedEvidence(group: readonly Part[]): Record<string, unknown> {
  const first = group[0];
  const fromMs = first.sourceStartAt.getTime();
  const untilMs = group[group.length - 1].sourceEndAt.getTime();
  const durationMs = untilMs - fromMs;
  const observedMs = group.reduce(
    (sum, p) =>
      sum +
      Math.min(
        visitOf(p)?.observedMs ?? p.sourceEndAt.getTime() - p.sourceStartAt.getTime(),
        p.sourceEndAt.getTime() - p.sourceStartAt.getTime()
      ),
    0
  );
  const inferredMs = Math.max(0, durationMs - observedMs);
  const minutes = (ms: number) => Math.round(ms / 60_000);
  const prior = first.evidence as { visit?: Record<string, unknown>; uncertainties?: string[] };
  return {
    ...first.evidence,
    visit: {
      ...prior.visit,
      durationMs,
      observedMs,
      inferredMs,
      gaps: group.reduce((n, p) => n + (visitOf(p)?.gaps ?? 0), 0) + group.length - 1,
      parts: group.map((p) => ({
        id: p.id,
        startAt: p.sourceStartAt.toISOString(),
        endAt: p.sourceEndAt.toISOString(),
      })),
    },
    mergedByEvent: true,
    supersededFindingIds: group.map((p) => p.id),
    uncertainties: [...new Set([...(prior.uncertainties ?? []), "stopInferred"])],
    explanation: explanation("stay.stop", {
      minutes: minutes(durationMs),
      observedMinutes: minutes(observedMs),
      inferredMinutes: minutes(inferredMs),
      radiusM: RADIUS_METERS,
      distanceM: (prior.visit?.distanceM as number | undefined) ?? 0,
    }),
  };
}

async function writeMerged(
  userId: string,
  generation: bigint,
  rev: number,
  group: readonly Part[]
): Promise<Published> {
  const first = group[0];
  const startAt = first.sourceStartAt;
  const endAt = group[group.length - 1].sourceEndAt;
  const key = visitEvidenceKey({
    startMs: startAt.getTime(),
    endMs: endAt.getTime(),
    lat: first.sourceLat,
    lon: first.sourceLon,
  });
  return publish(userId, generation, async (tx) => {
    const made = await tx.dawarichStay.createMany({
      skipDuplicates: true,
      data: [
        {
          userId,
          fingerprint: key,
          sourceStartAt: startAt,
          sourceEndAt: endAt,
          sourceLat: first.sourceLat,
          sourceLon: first.sourceLon,
          startAt,
          endAt,
          lat: first.lat,
          lon: first.lon,
          zone: first.zone,
          pointCount: 0,
          evidence: mergedEvidence(group) as object,
          placeId: first.placeId ?? undefined,
          tripId: first.tripId,
          name: first.name,
          provider: "travtrack",
          providerRev: rev,
          algorithmVersion: STAY_ALGORITHM,
          evidenceKey: key,
        },
      ],
    });
    // An answer that exists (even a rejected one) is not offered again, nor are the parts touched.
    if (!made.count) return "duplicate";
    const claimed = await tx.dawarichStay.updateMany({
      where: { userId, id: { in: group.map((p) => p.id) }, status: "pending" },
      data: { status: "superseded", resolvedAt: new Date() },
    });
    // A part answered meanwhile: undo the whole write rather than leave a half merge.
    if (claimed.count !== group.length) throw new PartChanged();
    return "created";
  });
}

class PartChanged extends Error {}

/** The day's open visit findings, merged where one event covers several. Returns the merged count. */
export async function mergeFindingsByEvent(args: {
  userId: string;
  generation: bigint;
  rev: number;
  window: { fromMs: number; untilMs: number };
  read: Pick<SafeSpan, "segments" | "removedAtMs">;
}): Promise<{ merged: number; interrupted: boolean }> {
  const { userId, window } = args;
  const rows = await prisma.dawarichStay.findMany({
    where: {
      userId,
      provider: "travtrack",
      status: "pending",
      sourceStartAt: { gte: new Date(window.fromMs), lt: new Date(window.untilMs) },
    },
    select: {
      id: true,
      sourceStartAt: true,
      sourceEndAt: true,
      sourceLat: true,
      sourceLon: true,
      lat: true,
      lon: true,
      zone: true,
      placeId: true,
      tripId: true,
      name: true,
      evidence: true,
    },
  });
  const parts = rows
    .map((r) => ({ ...r, evidence: (r.evidence ?? {}) as Record<string, unknown> }))
    // A finding of the visit projection that is not itself a merge.
    .filter((r) => r.evidence.visit && !r.evidence.mergedByEvent);
  let merged = 0;
  for (const group of mergeGroups(parts, args.read)) {
    let done: Published;
    try {
      done = await writeMerged(userId, args.generation, args.rev, group);
    } catch (error) {
      if (error instanceof PartChanged) continue;
      throw error;
    }
    if (done === "stale" || done === "revoked") return { merged, interrupted: true };
    if (done === "created") merged++;
  }
  return { merged, interrupted: false };
}

/**
 * Deleting an accepted merged visit hands its parts back as open findings (the undo the owner
 * asked for): the parts were linked to the visit on accept and are the only `superseded` rows
 * that carry its id. The accepted merged finding stays as the record, so the same merge is not
 * made again.
 */
export async function restoreMergedParts(
  tx: DbTransaction,
  userId: string,
  visitId: string
): Promise<number> {
  const { count } = await tx.dawarichStay.updateMany({
    where: { userId, visitId, status: "superseded" },
    data: { status: "pending", resolvedAt: null, visitId: null },
  });
  return count;
}
