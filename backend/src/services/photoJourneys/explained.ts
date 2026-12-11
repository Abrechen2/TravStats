import { prisma } from "../../db";
import { localDay } from "../../shared/time/instant";
import { zoneOfCoordinates } from "../../shared/time/resolveInput";
import { judgeCover, type CoverContext, type CoverVisit } from "../suggestions/covered";
import { visitDay } from "../places/visitTrip";
import type { ScanPhoto } from "./cluster";
import { photoCoverTarget } from "./coverAtScan";

/**
 * Photos a confirmed place visit already explains (owner, 2026-12-11): taken at
 * its place on its day, or already attached to it. They leave the journey scan
 * BEFORE the bursts are formed — a burst is judged as one point, so a visit's
 * pictures grouped with the next day's elsewhere were asked about again, with
 * those very pictures as the preview.
 */

const DAY_MS = 86_400_000;
const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** Visits keyed by their local day, so a photo is only compared with its own day's. */
function byDay(visits: readonly CoverVisit[]): Map<string, CoverVisit[]> {
  const days = new Map<string, CoverVisit[]>();
  for (const visit of visits) {
    const day = visitDay(visit);
    if (day === null) continue;
    days.set(day, [...(days.get(day) ?? []), visit]);
  }
  return days;
}

function takenAtVisit(photo: ScanPhoto, days: Map<string, CoverVisit[]>): boolean {
  const { takenAtMs, lat, lon } = photo;
  if (!Number.isFinite(takenAtMs) || lat === null || lon === null) return false;
  // A local day is at most one day off the UTC one: skip the zone lookup elsewhere.
  if (![-DAY_MS, 0, DAY_MS].some((d) => days.has(utcDay(takenAtMs + d)))) return false;
  const zone = zoneOfCoordinates(lat, lon);
  const day = zone ? localDay(new Date(takenAtMs), zone) : utcDay(takenAtMs);
  const visits = days.get(day);
  if (!visits) return false;
  const at = photoCoverTarget({ startMs: takenAtMs, endMs: takenAtMs }, { lat, lon }, null, zone);
  return judgeCover(at, { visits, lodgingStays: [] }).covered !== null;
}

export async function explainedByVisits(
  userId: string,
  photos: readonly ScanPhoto[],
  cover: CoverContext
): Promise<ReadonlySet<string>> {
  const attached = await prisma.placeVisitPhoto.findMany({
    where: { visit: { userId }, immichAssetId: { not: null } },
    select: { immichAssetId: true },
  });
  const linked = new Set(attached.map((p) => p.immichAssetId));
  const days = byDay(cover.visits);
  return new Set(photos.filter((p) => linked.has(p.id) || takenAtVisit(p, days)).map((p) => p.id));
}

/**
 * Open questions this scan no longer asks and that were built on explained
 * pictures. Derived rows without an answer: the next scan would write them
 * again if anything were still unexplained.
 */
export async function withdrawExplained(
  userId: string,
  explained: readonly ScanPhoto[],
  stillAsked: readonly string[]
): Promise<number> {
  if (explained.length === 0) return 0;
  const open = await prisma.photoJourney.findMany({
    where: {
      userId,
      status: "pending",
      kind: { not: "visit" },
      fingerprint: { notIn: [...stillAsked] },
    },
    select: { id: true, startDate: true, endDate: true },
  });
  const stale = open.filter((row) =>
    explained.some(
      (p) => p.takenAtMs >= row.startDate.getTime() && p.takenAtMs <= row.endDate.getTime()
    )
  );
  const { count } = await prisma.photoJourney.deleteMany({
    where: { userId, status: "pending", id: { in: stale.map((r) => r.id) } },
  });
  return count;
}
