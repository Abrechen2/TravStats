import { prisma } from "../../db";
import { LazyArray } from "../export/jsonStream";

/**
 * TravTrack's part of the account export (TravTrack plan T7): the owner's
 * whole history as it is stored — every point with the flights and trips it
 * is linked to, the privacy zones and the circles of former ones, the deleted
 * spans and the pauses the phone reported. The owner's own data, so it is
 * not privacy-cut; and it travels whatever the TravTrack switch says, like
 * every other domain of the export.
 *
 * Read in pages of `TRAVTRACK_EXPORT_PAGE` by `seq`, never as one Prisma read:
 * an account can hold a million points. `seq` goes out as a string — it is a
 * BIGSERIAL, and JSON has no 64-bit integer.
 */

export const TRAVTRACK_EXPORT_PAGE = 5000;

const POINT_SELECT = {
  id: true,
  seq: true,
  t: true,
  lat: true,
  lon: true,
  accuracyM: true,
  altitudeM: true,
  speedMps: true,
  course: true,
  motion: true,
  origin: true,
  originRef: true,
  deviceId: true,
  purpose: true,
  createdAt: true,
  links: { select: { entryKind: true, entryId: true } },
} as const;

/** The points page by page — never more than `page` rows in memory (forgejo#355). */
async function* iterateTravTrackPoints(
  userId: string,
  page: number
): AsyncGenerator<Record<string, unknown>> {
  let after: bigint | null = null;
  for (;;) {
    const rows: Array<{ seq: bigint; links: Array<{ entryKind: string; entryId: string }> }> =
      await prisma.travTrackPoint.findMany({
        where: { userId, ...(after !== null ? { seq: { gt: after } } : {}) },
        orderBy: { seq: "asc" },
        take: page,
        select: POINT_SELECT,
      });
    for (const { seq, links, ...rest } of rows) {
      yield {
        ...rest,
        seq: seq.toString(),
        links: links.map((l) => ({ kind: l.entryKind, id: l.entryId })),
      };
    }
    if (rows.length < page) break;
    after = rows[rows.length - 1].seq;
  }
}

/**
 * `points` is a `LazyArray`: it reads from the database while the export is
 * being written out (`services/export/jsonStream.ts`), so no caller ever holds
 * the whole history. Serialised it is the same JSON array as before.
 */
export async function buildTravTrackDataExport(
  userId: string,
  page: number = TRAVTRACK_EXPORT_PAGE
) {
  const points = new LazyArray(() => iterateTravTrackPoints(userId, page));
  const where = { userId };
  const [
    zones,
    zoneTombstones,
    deletedRanges,
    deletedPoints,
    gaps,
    legModes,
    stopPlaces,
    stopDismissals,
    fixedPlaces,
    placeSettings,
    daySourceChoices,
  ] = await Promise.all([
    prisma.travTrackPrivacyZone.findMany({
      where,
      orderBy: { createdAt: "asc" },
      select: { id: true, name: true, lat: true, lon: true, radiusM: true, createdAt: true },
    }),
    prisma.travTrackZoneTombstone.findMany({
      where,
      orderBy: { createdAt: "asc" },
      select: { lat: true, lon: true, radiusM: true, untilAt: true, createdAt: true },
    }),
    prisma.travTrackDeletedRange.findMany({
      where,
      orderBy: { fromAt: "asc" },
      select: { fromAt: true, toAt: true, createdAt: true },
    }),
    // A point deleted by itself: its second and when, never its position (only a digest is kept).
    prisma.travTrackDeletedPoint
      .findMany({ where, orderBy: { tS: "asc" }, select: { tS: true, createdAt: true } })
      .then((rows) => rows.map((r) => ({ at: new Date(r.tS * 1000), createdAt: r.createdAt }))),
    prisma.travTrackGap.findMany({
      where,
      orderBy: { fromAt: "asc" },
      select: { deviceId: true, fromAt: true, toAt: true, reason: true },
    }),
    // The owner's leg mode corrections (spec 2026-11-03-travtrack-legs): epoch ms as strings,
    // like `seq`, because the columns are 64-bit.
    prisma.travTrackLegMode
      .findMany({
        where,
        orderBy: { fromMs: "asc" },
        select: { fromMs: true, untilMs: true, mode: true, createdAt: true, updatedAt: true },
      })
      .then((rows) =>
        rows.map((r) => ({ ...r, fromMs: r.fromMs.toString(), untilMs: r.untilMs.toString() }))
      ),
    // The names the owner accepted for stops (spec "As built — stop places"), same encoding.
    prisma.travTrackStopPlace
      .findMany({
        where,
        orderBy: { fromMs: "asc" },
        select: {
          fromMs: true,
          untilMs: true,
          name: true,
          lat: true,
          lon: true,
          createdAt: true,
          updatedAt: true,
        },
      })
      .then((rows) =>
        rows.map((r) => ({ ...r, fromMs: r.fromMs.toString(), untilMs: r.untilMs.toString() }))
      ),
    // Stops the owner dismissed as only a wait (travtrack-stop-dismiss-wait), same encoding.
    prisma.travTrackStopDismissal
      .findMany({
        where,
        orderBy: { fromMs: "asc" },
        select: { fromMs: true, untilMs: true, createdAt: true },
      })
      .then((rows) =>
        rows.map((r) => ({ ...r, fromMs: r.fromMs.toString(), untilMs: r.untilMs.toString() }))
      ),
    // Fixed places (spec 2026-11-05-travtrack-fixed-places): the circles, and the home entry's
    // radius, window and the lodging switch. Home's own point is the home setting's, not here.
    prisma.travTrackFixedPlace.findMany({
      where,
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        name: true,
        kind: true,
        lat: true,
        lon: true,
        radiusM: true,
        window: true,
        category: true,
        categoryLabel: true,
        address: true,
        externalRef: true,
        zone: true,
        validFrom: true,
        validUntil: true,
        createdAt: true,
        updatedAt: true,
      },
    }),
    prisma.travTrackPlaceSettings.findUnique({
      where: { userId },
      select: {
        homeRadiusM: true,
        homeWindow: true,
        lodgingEnabled: true,
        lodgingRadiusM: true,
      },
    }),
    // The owner's per-day choices (best source per day): a source picked by hand and the
    // outlier decision. Only these travel; the rest of the row is re-derived from the points.
    prisma.travTrackDaySource
      .findMany({
        where: {
          userId,
          OR: [{ overrideSource: { not: null } }, { outlierDecision: { not: null } }],
        },
        orderBy: { day: "asc" },
        select: {
          day: true,
          zone: true,
          overrideSource: true,
          outlierDecision: true,
          updatedAt: true,
        },
      })
      .then((rows) => rows.map((r) => ({ ...r, day: r.day.toISOString().slice(0, 10) }))),
  ]);
  return {
    points,
    zones,
    zoneTombstones,
    deletedRanges,
    deletedPoints,
    gaps,
    legModes,
    stopPlaces,
    stopDismissals,
    fixedPlaces,
    placeSettings,
    daySourceChoices,
  };
}

/** Each user record with its `travtrack` section, one user at a time. */
export async function withTravTrackSections<T extends { id: string }>(
  users: readonly T[]
): Promise<Array<T & { travtrack: Awaited<ReturnType<typeof buildTravTrackDataExport>> }>> {
  const out: Array<T & { travtrack: Awaited<ReturnType<typeof buildTravTrackDataExport>> }> = [];
  for (const user of users)
    out.push({ ...user, travtrack: await buildTravTrackDataExport(user.id) });
  return out;
}
