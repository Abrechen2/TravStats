import { Router, Response, NextFunction } from "express";
import { scheduleVisitAutoLink } from "../services/places/visitPhotoAutoLink";
import { Prisma, type Place } from "../prisma";
import { prisma } from "../db";
import { authenticate, requireWriteScope, AuthRequest } from "../middleware/auth";
import { AppError } from "../middleware/errorHandler";
import { fileReceipts, takeDocumentIds } from "../services/documents/documentService";
import { createOnce, takeClientRef, type ClaimClientRef } from "../services/sync/clientRef";
// A visit must never attach itself to someone else's trip by id. The rule
// lived here first and now serves every domain that links to a trip (AUD-038).
import { assertTripOwned } from "../utils/ownedReferences";
import { resolveCountryCode } from "../shared/geo/countryCode";
import { completeAddressFromCoordinates } from "../services/geo/nominatim";
import { getContinent } from "../utils/continents";
import { recheckAchievements } from "../utils/achievements";
import {
  classifyVisit,
  isEffectivelyVisited,
  visitCountsForYear,
  visitPromotesPlace,
} from "../shared/placeCounting";
import { deletePlacePhotoFile } from "../middleware/upload";
import logger from "../utils/logger";
import { toPhotoDto, VISIT_PHOTO_INCLUDE } from "./places/visitPhotoDto";
import { visitTimeColumns } from "./places/visitTime";
import { timeErrorFromZod } from "../shared/time/errors";
import { normaliseNamePair } from "../services/geo/gluedPlaceName";
import { assertPlaceCategoryAllowed } from "../services/places/placeCategoryDefs";
import { tripForVisitDay } from "../services/places/visitTrip";
import { findPlaceIdByRef, promoteOwnAlias, refHeldElsewhere } from "../services/places/placeRefs";
import {
  createPlaceSchema,
  updatePlaceSchema,
  createVisitSchema,
  updateVisitSchema,
  placeQuerySchema,
} from "../schemas/place";

// No rate limiter: per-user CRUD over the caller's own places and visits, every
// handler scoped by `userId` and bounded by their own row count. The expensive
// neighbours are limited where they live — the geocoder behind the place picker
// in `geo.ts`, the visit-photo upload in `places/visitPhotos.ts`, and the
// checklist suggestion sweep in `placeLists/curated.ts`. This router only
// stores what those produced.
const router = Router();
router.use(authenticate);
// Method-aware: GET passes through, so read-only PATs keep read access but
// cannot POST/PATCH/DELETE — consistent with routes/cruises.ts and lodging.ts.
router.use(requireWriteScope);

const requireUser = (req: AuthRequest): string => {
  if (!req.userId) throw new AppError("Not authenticated", 401);
  return req.userId;
};

import { visitTime, withVisitTimes } from "../services/places/timesDto";
import { visitDocumentCounts } from "../services/places/visitDocumentCounts";
import type { PlaceTimes, VisitTimes } from "../schemas/times";
import { restoreMergedParts } from "../services/travtrack/visits/eventMerge";
import {
  SHARE_TX_TIMEOUT_MS,
  propagateDelete,
  propagateWrite,
  shareSnapshot,
} from "../services/sharing/propagate";

type PlaceVisit = PlaceRow["visits"][number];

export const PLACE_INCLUDE = { visits: true } satisfies Prisma.PlaceInclude;
export type PlaceRow = Prisma.PlaceGetPayload<{ include: typeof PLACE_INCLUDE }>;

/**
 * The DETAIL view additionally carries each visit's photo proof. Deliberately
 * not folded into `PLACE_INCLUDE`: the list endpoint uses that for every row,
 * and a gallery per row is a page of joins nobody asked for.
 */
const PLACE_DETAIL_INCLUDE = {
  visits: {
    include: {
      photos: { orderBy: [{ sortIdx: "asc" }, { createdAt: "asc" }], include: VISIT_PHOTO_INCLUDE },
    },
  },
} satisfies Prisma.PlaceInclude;

interface PlaceAggregates {
  /** Visits that actually happened — future-dated ones excluded. */
  visitCount: number;
  /** Total rows, including planned ones. The list shows both, separately. */
  plannedVisitCount: number;
  /** Most recent COMPLETED visit; null when undated or never visited. */
  lastVisitAt: Date | null;
  /** The same visit's time as a TimeValue (ADR 0002 phase 4). */
  times: PlaceTimes;
  /**
   * Derived, never stored. Resolved from the country code with the coordinates
   * as the fallback, through the same module the achievement engine uses — so
   * a continent on a list row and a continent behind a badge cannot disagree.
   */
  continent: string | null;
}

function computeAggregates(
  place: { lat: number; lon: number; isoCountryCode: string | null },
  visits: PlaceRow["visits"],
  now = new Date()
): PlaceAggregates {
  let visitCount = 0;
  let plannedVisitCount = 0;
  let lastVisitAt: Date | null = null;
  let lastVisit: PlaceRow["visits"][number] | null = null;

  for (const v of visits) {
    if (classifyVisit(v, now) === "planned") {
      plannedVisitCount += 1;
      continue;
    }
    visitCount += 1;
    if (v.visitedAt && (lastVisitAt === null || v.visitedAt > lastVisitAt)) {
      lastVisitAt = v.visitedAt;
      lastVisit = v;
    }
  }
  return {
    visitCount,
    plannedVisitCount,
    lastVisitAt,
    times: { lastVisit: lastVisit ? visitTime(lastVisit) : null },
    continent: getContinent(place.lat, place.lon, place.isoCountryCode),
  };
}

type DecoratedPlace = PlaceRow & PlaceAggregates;

/**
 * Generic over the include shape so the detail view keeps its photos in the
 * TYPE and not only at runtime — a spread that silently widens the payload
 * while the signature claims otherwise is how a field ends up undocumented.
 */
export function decorate<
  T extends {
    visits: PlaceRow["visits"];
    lat: number;
    lon: number;
    isoCountryCode: string | null;
  },
>(
  place: T,
  now = new Date()
): Omit<T, "visits"> & {
  visits: Array<T["visits"][number] & { times: VisitTimes }>;
} & PlaceAggregates {
  return {
    ...place,
    visits: place.visits.map((v) => withVisitTimes(v as T["visits"][number])),
    ...computeAggregates(place, place.visits, now),
    ...effectiveVisited(place, now),
  };
}

/** `visited` as the logbook reads it: an elapsed plan counts (shared/placeCounting). */
function effectiveVisited(
  place: {
    visited?: boolean;
    curatedItemId?: string | null;
    updatedAt?: Date;
    visits: PlaceRow["visits"];
  },
  now: Date
): { visited?: boolean } {
  if (place.visited === undefined || place.updatedAt === undefined) return {};
  return {
    visited: isEffectivelyVisited(
      { visited: place.visited, curatedItemId: place.curatedItemId, updatedAt: place.updatedAt },
      place.visits,
      now
    ),
  };
}

/**
 * Sorting happens in memory for the two DERIVED keys (`visitCount`,
 * `lastVisit`) because neither is a column — they fall out of the visit rows
 * after the future-date rule has been applied, and pushing that into SQL would
 * mean encoding the rule twice. Everything else sorts in the database.
 *
 * The `limit` cap (500) is what keeps this honest: it is not a page of an
 * unbounded set being silently reordered.
 */
function sortDecorated(
  places: DecoratedPlace[],
  sortBy: string,
  sortOrder: "asc" | "desc"
): DecoratedPlace[] {
  if (sortBy !== "visitCount" && sortBy !== "lastVisit") return places;
  const dir = sortOrder === "asc" ? 1 : -1;
  return [...places].sort((a, b) => {
    if (sortBy === "visitCount") return (a.visitCount - b.visitCount) * dir;
    const av = a.lastVisitAt?.getTime() ?? -Infinity;
    const bv = b.lastVisitAt?.getTime() ?? -Infinity;
    return (av - bv) * dir;
  });
}

const orderByFor = (
  sortBy: string,
  sortOrder: "asc" | "desc"
): Prisma.PlaceOrderByWithRelationInput | undefined => {
  switch (sortBy) {
    case "name":
      return { name: sortOrder };
    case "city":
      return { city: sortOrder };
    case "category":
      return { category: sortOrder };
    case "createdAt":
      return { createdAt: sortOrder };
    default:
      // Derived keys are ordered after the fact; give the DB a stable base
      // order so the in-memory sort is deterministic for ties.
      return { name: "asc" };
  }
};

/**
 * The photo filenames hanging off a place or a visit.
 *
 * Read BEFORE the parent row is deleted: the cascade takes the photo rows with
 * it, and afterwards there is nothing left to ask which files they named.
 */
async function placePhotoFilenames(
  scope: { placeId: string } | { placeVisitId: string }
): Promise<string[]> {
  const where: Prisma.PlaceVisitPhotoWhereInput =
    "placeId" in scope
      ? { visit: { placeId: scope.placeId } }
      : { placeVisitId: scope.placeVisitId };
  const rows = await prisma.placeVisitPhoto.findMany({ where, select: { filename: true } });
  // A photo that became an Immich link has no copy to remove (forgejo#21).
  return rows.flatMap((r) => (r.filename ? [r.filename] : []));
}

/**
 * Delete the bytes, after the rows are gone.
 *
 * Order matters and is the same one `routes/places/visitPhotos.ts` states for a
 * single photo: row first, bytes second. The other way round can delete a file
 * and then fail the row, leaving a photo the UI still lists and can never show.
 * A file that cannot be removed is logged, not thrown — the delete the user
 * asked for has already succeeded, and failing it now would be a lie about what
 * happened.
 */
function removePlacePhotoFiles(filenames: readonly string[]): void {
  for (const filename of filenames) {
    try {
      deletePlacePhotoFile(filename);
    } catch (error) {
      logger.warn(
        { operation: "place_photo_file_orphaned", filename, error },
        "photo row deleted but its file could not be removed"
      );
    }
  }
}

// ---------------------------------------------------------------- list

router.get("/", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    const parsed = placeQuerySchema.safeParse(req.query);
    if (!parsed.success) throw new AppError(parsed.error.message, 400);
    const { q, category, country, visited, tripId, year, sortBy, sortOrder, limit, offset } =
      parsed.data;

    const where: Prisma.PlaceWhereInput = { userId };
    if (category) where.category = category;
    if (typeof visited === "boolean") where.visited = visited;
    if (country) where.isoCountryCode = country.toUpperCase();
    if (q) {
      where.OR = [
        { name: { contains: q, mode: "insensitive" } },
        { localName: { contains: q, mode: "insensitive" } },
        { city: { contains: q, mode: "insensitive" } },
        { address: { contains: q, mode: "insensitive" } },
      ];
    }
    if (tripId) where.visits = { some: { tripId } };

    // `visitCount` and `lastVisit` are derived from each place's visits, not
    // plain columns. They were paginated in NAME order and only then sorted, so
    // "most visited" ranked an alphabetical slice rather than the list — page 1
    // of a sort by visit count showed the most-visited places whose names begin
    // with A (AUD-072). Same shape, same fix and same reason as
    // `routes/lodging.ts`: fetch the filtered set, decorate, sort, and ONLY
    // THEN slice — sort-then-paginate, never the other way around.
    const now = new Date();
    // A year filter cannot be a column predicate either — a visit's year is read on the place's own
    // calendar — so it takes the same fetch, filter, sort, then slice path.
    if (year !== undefined || sortBy === "visitCount" || sortBy === "lastVisit") {
      const all = await prisma.place.findMany({
        where,
        include: PLACE_INCLUDE,
        // A plain column keeps its database order (`orderByFor` falls back to name for the derived
        // keys), so ties do not shuffle between requests.
        orderBy: orderByFor(sortBy, sortOrder),
      });
      const inYear =
        year === undefined
          ? all
          : all.filter((r) => r.visits.some((v) => visitCountsForYear(v, year, now)));
      const decorated = inYear.map((r) => decorate(r, now));
      const sorted = sortDecorated(decorated, sortBy, sortOrder);
      res.json({
        success: true,
        data: sorted.slice(offset, offset + limit),
        meta: { total: sorted.length, limit, offset },
      });
      return;
    }

    // A plain column: the database can order it, so the page bounds the work.
    const [rows, total] = await Promise.all([
      prisma.place.findMany({
        where,
        include: PLACE_INCLUDE,
        orderBy: orderByFor(sortBy, sortOrder),
        take: limit,
        skip: offset,
      }),
      prisma.place.count({ where }),
    ]);

    res.json({
      success: true,
      data: rows.map((r) => decorate(r, now)),
      meta: { total, limit, offset },
    });
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------- read

router.get("/:id", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    const place = await prisma.place.findFirst({
      where: { id: req.params.id, userId },
      include: PLACE_DETAIL_INCLUDE,
    });
    if (!place) throw new AppError("Place not found", 404);
    const decorated = decorate(place);
    const documentCounts = await visitDocumentCounts(
      userId,
      decorated.visits.map((v) => v.id)
    );
    res.json({
      success: true,
      data: {
        ...decorated,
        visits: decorated.visits.map((v) => ({
          ...v,
          photos: v.photos.map(toPhotoDto),
          documentCount: documentCounts.get(v.id) ?? 0,
        })),
      },
    });
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------- create

router.post("/", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    // An outbox replay carries the key it minted (forgejo#283): a repeat
    // answers the place the first POST made, 200 instead of 201.
    const { clientRef, rest: body } = takeClientRef(req.body);
    const { created, result } = await createOnce({
      userId,
      clientRef,
      kind: "place",
      payload: body,
      create: (claim) => createPlace(userId, body, claim),
      replay: async (id) => {
        const place = await prisma.place.findFirst({
          where: { id, userId },
          include: PLACE_INCLUDE,
        });
        return place && { place, deduped: false };
      },
    });
    if (result.deduped) {
      res.status(200).json({ success: true, data: decorate(result.place), deduped: true });
      return;
    }
    if (created) await recheckAchievements(userId, "place create");
    res.status(created ? 201 : 200).json({ success: true, data: decorate(result.place) });
  } catch (error) {
    next(error);
  }
});

async function createPlace(
  userId: string,
  body: unknown,
  claim: ClaimClientRef
): Promise<{ place: PlaceRow; deduped: boolean }> {
  const parsed = createPlaceSchema.safeParse(body);
  if (!parsed.success) throw new AppError(parsed.error.message, 400);
  const input = parsed.data;
  await assertPlaceCategoryAllowed(userId, input.category);

  // Dedup on the geocoder reference, so picking the same restaurant out of
  // search twice yields one row rather than a second pin on top of the
  // first. Hand-entered places carry no ref and are never blocked by this.
  // The reference may also be an alias a merge left on a place (forgejo#232):
  // `findPlaceIdByRef` asks the column AND the aliases. Nothing is created,
  // so a client ref stays unspent and a repeat finds the same place again.
  if (input.externalRef) {
    const holderId = await findPlaceIdByRef(prisma, userId, input.externalRef);
    const existing = holderId
      ? await prisma.place.findFirst({ where: { id: holderId, userId }, include: PLACE_INCLUDE })
      : null;
    if (existing) return { place: existing, deduped: true };
  }

  // Whatever the input method, the row ends up with a complete location —
  // the same rule lodging follows (`routes/lodgingGeocode.ts`). A place
  // entered by dropping a pin has a name and nothing else; the city and
  // country it needs to be grouped, filtered and flagged come from the pin.
  // Awaited here, unlike on the checklist tick: this is one row on an
  // explicit save, so the address is present in the response the form gets
  // back rather than appearing a second later.
  const completed = await completeAddressFromCoordinates({
    lat: input.lat,
    lon: input.lon,
    address: input.address,
    city: input.city,
    country: input.country,
  });
  const country = input.country ?? completed?.country ?? null;
  const names = normaliseNamePair(input.name, input.localName);

  const place = await prisma.$transaction(async (tx) => {
    const row = await tx.place.create({
      data: {
        userId,
        name: names.name,
        localName: names.localName,
        category: input.category,
        lat: input.lat,
        lon: input.lon,
        address: input.address ?? completed?.address ?? null,
        city: input.city ?? completed?.city ?? null,
        country,
        isoCountryCode: resolveCountryCode(country),
        externalRef: input.externalRef ?? null,
        notes: input.notes ?? null,
        tags: input.tags ?? [],
        visited: input.visited,
        countryVisitKind: input.countryVisitKind,
        dataSource: "manual",
      },
      include: PLACE_INCLUDE,
    });
    await claim(tx, row.id);
    return row;
  });
  return { place, deduped: false };
}

// ---------------------------------------------------------------- update

/**
 * The name pair a PATCH writes. A `localName` sent (null included) is the
 * writer's word; a `name` sent alone keeps a stored second name, and only a
 * place that has none gets a glued name split (`geo/gluedPlaceName.ts`).
 */
function namesForUpdate(
  input: { name?: string; localName?: string | null },
  existing: { name: string; localName: string | null }
): { name?: string; localName?: string | null } {
  if (input.localName !== undefined) {
    return normaliseNamePair(input.name ?? existing.name, input.localName);
  }
  if (input.name === undefined) return {};
  return { name: input.name };
}

router.patch("/:id", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    const existing = await prisma.place.findFirst({ where: { id: req.params.id, userId } });
    if (!existing) throw new AppError("Place not found", 404);

    const parsed = updatePlaceSchema.safeParse(req.body);
    if (!parsed.success) throw new AppError(parsed.error.message, 400);
    const input = parsed.data;
    if (input.category !== undefined) {
      await assertPlaceCategoryAllowed(userId, input.category, existing.category);
    }

    const data: Prisma.PlaceUpdateInput = { ...namesForUpdate(input, existing) };
    if (input.category !== undefined) data.category = input.category;
    if (input.lat !== undefined) data.lat = input.lat;
    if (input.lon !== undefined) data.lon = input.lon;
    if (input.address !== undefined) data.address = input.address;
    if (input.city !== undefined) data.city = input.city;
    if (input.notes !== undefined) data.notes = input.notes;
    if (input.tags !== undefined) data.tags = input.tags;
    if (input.visited !== undefined) data.visited = input.visited;
    if (input.countryVisitKind !== undefined) data.countryVisitKind = input.countryVisitKind;
    if (input.externalRef !== undefined) {
      // A reference another place answers to — as its own or as an alias a
      // merge left on it — is that place's identity; writing it here would make
      // two places one object again. Refused like the column's own unique
      // index refuses a second holder (409 DUPLICATE).
      if (
        input.externalRef !== null &&
        (await refHeldElsewhere(prisma, userId, input.externalRef, existing.id))
      ) {
        throw new AppError("Another place already answers to this reference", 409, "DUPLICATE");
      }
      data.externalRef = input.externalRef;
    }
    // The derived code moves with the text it was derived from, always in the
    // same statement — the two must never disagree.
    if (input.country !== undefined) {
      data.country = input.country;
      data.isoCountryCode = resolveCountryCode(input.country);
    }

    // One transaction: promoting one of the place's own aliases to its primary
    // swaps the two (`promoteOwnAlias`) together with the write.
    const place = await prisma.$transaction(async (tx) => {
      if (input.externalRef) {
        await promoteOwnAlias(tx, userId, existing.id, existing.externalRef, input.externalRef);
      }
      return tx.place.update({ where: { id: existing.id }, data, include: PLACE_INCLUDE });
    });

    await recheckAchievements(userId, "place update");

    res.json({ success: true, data: decorate(place) });
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------- delete

router.delete("/:id", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    const existing = await prisma.place.findFirst({ where: { id: req.params.id, userId } });
    if (!existing) throw new AppError("Place not found", 404);

    // Visits cascade at the DB level; deleting the place deletes its history,
    // which is what "delete this place" means.
    //
    // The cascade reaches the photo ROWS and nothing reaches their BYTES, so
    // every photo of every visit stayed on disk for ever — invisible, since
    // the row that named it was gone (AUD-073). Filenames are read before the
    // delete, because afterwards there is nothing left to ask.
    const orphanedFiles = await placePhotoFilenames({ placeId: existing.id });
    await prisma.place.delete({ where: { id: existing.id } });
    removePlacePhotoFiles(orphanedFiles);

    await recheckAchievements(userId, "place delete");

    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

// ---------------------------------------------------------------- visits

router.post("/:id/visits", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    const place = await prisma.place.findFirst({ where: { id: req.params.id, userId } });
    if (!place) throw new AppError("Place not found", 404);

    // An outbox replay carries the key it minted (forgejo#283); the place is
    // part of what makes two writes "the same".
    const { clientRef, rest: body } = takeClientRef(req.body);
    const { created, result: visit } = await createOnce({
      userId,
      clientRef,
      kind: "placeVisit",
      payload: { placeId: place.id, body },
      create: (claim) => createVisit(userId, place, body, req, claim),
      replay: (id) => prisma.placeVisit.findFirst({ where: { id, userId, placeId: place.id } }),
    });
    if (created) {
      await recheckAchievements(userId, "visit create");
      scheduleVisitAutoLink(userId, visit.id);
    }

    res.status(created ? 201 : 200).json({ success: true, data: withVisitTimes(visit) });
  } catch (error) {
    next(error);
  }
});

async function createVisit(
  userId: string,
  place: Place,
  body: unknown,
  req: AuthRequest,
  claim: ClaimClientRef
): Promise<PlaceVisit> {
  const parsed = createVisitSchema.safeParse(body);
  if (!parsed.success) {
    throw timeErrorFromZod(parsed.error) ?? new AppError(parsed.error.message, 400);
  }
  const input = parsed.data;
  await assertTripOwned(input.tripId, userId);
  const { columns: time, writtenVia } = await visitTimeColumns(input.visitedAt ?? null, place, req);
  // Absent and null are two statements (Zod keeps the key out when it was
  // not sent): no `tripId` at all means "file it where it belongs", which the
  // visit's own day answers when exactly one trip spans it; `tripId: null`
  // means "on no trip" and is kept (forgejo#199).
  const tripId =
    input.tripId !== undefined ? input.tripId : await tripForVisitDay(prisma, userId, time);
  const documentIds = await takeDocumentIds(userId, body);

  // Recording a visit that HAPPENED is the statement "I was here", so it
  // promotes the place out of the wishlist in the SAME transaction. Leaving
  // `visited` untouched there is the silent-wrong-count bug the default
  // guards against: invisible until a headline number is wrong.
  //
  // A FUTURE-dated visit is the opposite statement — "I will be here" — and
  // must not promote anything. Flipping the flag for it made the place read
  // "Besucht" the moment a plan was entered, which is how a place you have
  // never been to ends up in the visited count. The rule is
  // `visitPromotesPlace`, asked of the INSTANT: the legacy wall-clock column
  // alone runs ahead east of UTC, and a visit logged in Korea within nine
  // hours read as a plan and never promoted its place (24 places, 2026-10).
  //
  // One-directional on purpose: nothing here ever sets `visited` back to
  // false. A place may legitimately be visited with no visit rows at all
  // ("I have been to that Maccis, no idea when"), and recomputing the flag
  // from the visits would erase exactly that.
  const happened = visitPromotesPlace(time);

  // The key and the documents commit with the visit (forgejo#283).
  return prisma.$transaction(
    async (tx) => {
      const visit = await tx.placeVisit.create({
        data: {
          placeId: place.id,
          userId,
          tripId,
          ...time,
          writtenVia,
          orderIdx: input.orderIdx ?? 0,
          notes: input.notes ?? null,
          rating: input.rating ?? null,
          // Undefined: the trip's category decides (services/purpose/tripInheritance.ts).
          purpose: input.purpose,
        },
      });
      if (happened && !place.visited) {
        await tx.place.update({ where: { id: place.id }, data: { visited: true } });
      }
      await claim(tx, visit.id);
      await fileReceipts(tx, userId, documentIds, { type: "placeVisit", id: visit.id });
      // A visit on a shared trip reaches the other members (owner, 2026-11-29).
      await propagateWrite(tx, userId, "placeVisit", visit.id);
      return visit;
    },
    { timeout: SHARE_TX_TIMEOUT_MS }
  );
}

router.patch("/visits/:visitId", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    const existing = await prisma.placeVisit.findFirst({
      where: { id: req.params.visitId, userId },
    });
    if (!existing) throw new AppError("Visit not found", 404);

    const parsed = updateVisitSchema.safeParse(req.body);
    if (!parsed.success) {
      throw timeErrorFromZod(parsed.error) ?? new AppError(parsed.error.message, 400);
    }
    const input = parsed.data;
    if (input.tripId !== undefined) await assertTripOwned(input.tripId, userId);

    const data: Prisma.PlaceVisitUpdateInput = {};
    const placeId = input.placeId ?? existing.placeId;
    if (placeId !== existing.placeId) {
      // Only one of the account's own places: another account's place is "not found".
      const target = await prisma.place.findFirst({ where: { id: placeId, userId } });
      if (!target) throw new AppError("Place not found", 404);
      data.place = { connect: { id: target.id } };
    }
    if (input.visitedAt !== undefined) {
      const place = await prisma.place.findUniqueOrThrow({
        where: { id: placeId },
        select: { id: true, lat: true, lon: true },
      });
      const { columns, writtenVia } = await visitTimeColumns(input.visitedAt, place, req);
      Object.assign(data, columns, { writtenVia });
    }
    if (input.orderIdx !== undefined) data.orderIdx = input.orderIdx;
    if (input.notes !== undefined) data.notes = input.notes;
    if (input.rating !== undefined) data.rating = input.rating;
    // Omitted keeps the stored purpose; an older client never resets it.
    if (input.purpose !== undefined) data.purpose = input.purpose;
    if (input.tripId !== undefined) {
      data.trip = input.tripId ? { connect: { id: input.tripId } } : { disconnect: true };
    }

    const visit = await prisma.$transaction(
      async (tx) => {
        const before = await shareSnapshot(tx, "placeVisit", existing.id);
        const updated = await tx.placeVisit.update({ where: { id: existing.id }, data });
        await propagateWrite(tx, userId, "placeVisit", existing.id, before);
        return updated;
      },
      { timeout: SHARE_TX_TIMEOUT_MS }
    );
    // An expense may only name a visit of its own trip (forgejo#429): a visit
    // that moves to another trip, or off its trip, lets go of those costs. The
    // expenses stay on their trip.
    if (input.tripId !== undefined && (input.tripId ?? null) !== existing.tripId) {
      await prisma.tripExpense.updateMany({
        where: { userId, placeVisitId: existing.id },
        data: { placeVisitId: null },
      });
    }

    // Moving a planned visit into the past is the same statement as recording
    // one, so it promotes the place too. The reverse does NOT demote it — see
    // the create handler for why the flag is one-directional.
    if (visitPromotesPlace(visit)) {
      await prisma.place.updateMany({
        where: { id: visit.placeId, userId, visited: false },
        data: { visited: true },
      });
    }

    await recheckAchievements(userId, "visit update");
    // The day (and so the photos) moved with the time.
    if (input.visitedAt !== undefined) scheduleVisitAutoLink(userId, visit.id);

    res.json({ success: true, data: withVisitTimes(visit) });
  } catch (error) {
    next(error);
  }
});

router.delete("/visits/:visitId", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    const existing = await prisma.placeVisit.findFirst({
      where: { id: req.params.visitId, userId },
    });
    if (!existing) throw new AppError("Visit not found", 404);

    // Deleting the last visit does NOT reset `visited`. The two are separate
    // questions (shared/placeCounting.ts): removing a wrong date is not the
    // same statement as "I was never here", and the user can say the latter
    // explicitly on the place itself.
    const orphanedFiles = await placePhotoFilenames({ placeVisitId: existing.id });
    await prisma.$transaction(
      async (tx) => {
        const before = await shareSnapshot(tx, "placeVisit", existing.id);
        await restoreMergedParts(tx, userId, existing.id);
        await tx.placeVisit.delete({ where: { id: existing.id } });
        // The other members are told; their copies stay (sharing decision 3).
        await propagateDelete(tx, userId, before);
      },
      { timeout: SHARE_TX_TIMEOUT_MS }
    );
    removePlacePhotoFiles(orphanedFiles);

    await recheckAchievements(userId, "visit delete");

    res.json({ success: true });
  } catch (error) {
    next(error);
  }
});

export default router;
