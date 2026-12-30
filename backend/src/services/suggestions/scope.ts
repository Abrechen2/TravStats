import { prisma } from "../../db";
import { Prisma } from "../../prisma";

/**
 * Which suggestions one write can have changed the answer for (forgejo#439):
 * those near the written entry's days, near a written place's pin, on a written
 * trip, or closed by the entry the request names. A write used to re-judge
 * every pending suggestion of the account.
 */

/** What the after-write listener knows about a request. */
export interface SuggestionWrite {
  /** Rows of the account changed from here on are what the request wrote. */
  since: Date;
  /** Ids the request names (path and body): the only trace a delete leaves. */
  entryIds: string[];
  /** The request wrote a place or a lodging itself: its pin may be new or moved. */
  pins: boolean;
}

export interface ReconcileScope {
  windows: { from: Date; to: Date }[];
  points: { lat: number; lon: number; deg: number }[];
  tripIds: string[];
  entryIds: string[];
}

const DAY_MS = 86_400_000;
/** A local day's offset from its UTC date, plus an overnight finding's extra day. */
const MARGIN_MS = 3 * DAY_MS;
/** About 1 km of latitude: wider than any venue radius, so it only preselects. */
const POINT_DEG = 0.01;
/** A lodging also covers by name, out to `NAME_RADIUS_M` (10 km). */
const LODGING_DEG = 0.1;
const ID_KEYS = ["id", "placeId", "lodgingId"] as const;

export function mergeWrites(a: SuggestionWrite, b: SuggestionWrite): SuggestionWrite {
  return {
    since: a.since < b.since ? a.since : b.since,
    entryIds: [...new Set([...a.entryIds, ...b.entryIds])],
    pins: a.pins || b.pins,
  };
}

/** Overlapping windows become one, so an import of a month asks for one range. */
function mergeWindows(windows: ReconcileScope["windows"]): ReconcileScope["windows"] {
  const out: ReconcileScope["windows"] = [];
  for (const w of [...windows].sort((a, b) => a.from.getTime() - b.from.getTime())) {
    const last = out[out.length - 1];
    if (!last || w.from.getTime() > last.to.getTime() + DAY_MS) out.push({ ...w });
    else if (w.to > last.to) last.to = w.to;
  }
  return out;
}

export async function scopeOfWrite(
  userId: string,
  { since, entryIds, pins }: SuggestionWrite
): Promise<ReconcileScope> {
  const mine = { userId, updatedAt: { gte: since } };
  const stayDays = {
    checkIn: true,
    checkOut: true,
    checkInDate: true,
    checkOutDate: true,
  } as const;
  const [visits, places, stays, lodgings, flights, stops, trips] = await Promise.all([
    prisma.placeVisit.findMany({ where: mine, select: { visitedAt: true, visitedAtUtc: true } }),
    pins ? prisma.place.findMany({ where: mine, select: { lat: true, lon: true } }) : [],
    prisma.lodgingStay.findMany({ where: mine, select: stayDays }),
    pins ? prisma.lodging.findMany({ where: mine, select: { lat: true, lon: true } }) : [],
    prisma.flight.findMany({ where: mine, select: { departureTime: true, arrivalTime: true } }),
    prisma.tripStop.findMany({
      where: { trip: { userId }, updatedAt: { gte: since } },
      select: { startDate: true, endDate: true },
    }),
    prisma.trip.findMany({
      where: mine,
      select: { id: true, startDate: true, endDate: true },
    }),
  ]);
  const spans: [Date | null | undefined, Date | null | undefined][] = [
    ...visits.map((v): [Date | null, null] => [v.visitedAtUtc ?? v.visitedAt, null]),
    ...stays.map((s): [Date | null, Date | null] => [
      s.checkInDate ?? s.checkIn,
      s.checkOutDate ?? s.checkOut,
    ]),
    ...flights.map((f): [Date | null, Date | null] => [f.departureTime, f.arrivalTime]),
    ...[...stops, ...trips].map((t): [Date | null, Date | null] => [t.startDate, t.endDate]),
  ];
  const windows = spans.flatMap(([a, b]) => {
    const from = a ?? b;
    return from ? [{ from, to: b ?? from }] : [];
  });
  return {
    windows: mergeWindows(windows),
    points: [
      ...places.map(({ lat, lon }) => ({ lat, lon, deg: POINT_DEG })),
      ...lodgings.flatMap(({ lat, lon }) =>
        lat === null || lon === null ? [] : [{ lat, lon, deg: LODGING_DEG }]
      ),
    ],
    tripIds: trips.map((t) => t.id),
    entryIds,
  };
}

const around = (p: ReconcileScope["points"][number]) => {
  const lonDeg = p.deg / Math.max(Math.cos((p.lat * Math.PI) / 180), 0.1);
  return {
    lat: { gte: p.lat - p.deg, lte: p.lat + p.deg },
    lon: { gte: p.lon - lonDeg, lte: p.lon + lonDeg },
  };
};

const reach = (w: { from: Date; to: Date }) => ({
  latestStart: new Date(w.to.getTime() + MARGIN_MS),
  earliestEnd: new Date(w.from.getTime() - MARGIN_MS),
});

/** The covered rows an id of the request closed, by what `coveredBy` records. */
const coveredByAny = <K extends string>(column: K, ids: readonly string[]) =>
  ids.flatMap((id) =>
    ID_KEYS.map(
      (key) =>
        ({
          status: "covered",
          [column]: { path: ["coveredBy", key], equals: id },
        }) as { status: string } & Record<K, Prisma.JsonFilter>
    )
  );

/** An empty OR matches nothing, so a write that touched no entry reads no row. */
export function photoScope(scope: ReconcileScope): Prisma.PhotoJourneyWhereInput {
  return {
    OR: [
      ...scope.windows.map((w) => ({
        startDate: { lte: reach(w).latestStart },
        endDate: { gte: reach(w).earliestEnd },
      })),
      // "The place exists, the visit is missing" has no day to go by. A visit
      // write touches its place too, which is why only a pin write asks this.
      ...scope.points.map(around),
      ...(scope.tripIds.length ? [{ tripId: { in: scope.tripIds } }] : []),
      ...coveredByAny("resolution", scope.entryIds),
    ],
  };
}

export function stayScope(scope: ReconcileScope): Prisma.DawarichStayWhereInput {
  return {
    OR: [
      ...scope.windows.map((w) => ({
        startAt: { lte: reach(w).latestStart },
        endAt: { gte: reach(w).earliestEnd },
      })),
      ...scope.points.map(around),
      ...(scope.tripIds.length ? [{ tripId: { in: scope.tripIds } }] : []),
      ...coveredByAny("evidence", scope.entryIds),
    ],
  };
}
