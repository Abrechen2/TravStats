import { Router, Response, NextFunction } from "express";
import { idsInLocalMonth, idsInLocalYear, type UtcWindow } from "../services/transport/localYear";
import { localDay } from "../shared/time/instant";
import { readLogbookPage } from "../services/transport/logbookPage";
import { deleteTransportEntry } from "../services/transport/deleteEntry";
import type { z } from "zod";

import { prisma } from "../db";
import { Prisma } from "../prisma";
import { authenticate, requireWriteScope, AuthRequest } from "../middleware/auth";
import { rentalCreationLimiter } from "../middleware/rateLimit";
import { AppError, zodTimeIssue } from "../middleware/errorHandler";
import {
  createRentalSchema,
  rentalQuerySchema,
  strayFoldKey,
  updateRentalSchema,
  type RentalQueryInput,
} from "../schemas/rental";
import { withRentalReadFields } from "../services/rental/rentalDto";
import {
  RENTAL_INCLUDE,
  createRentalRow,
  updateRentalRow,
} from "../services/rental/rentalRowWrite";
import { rentalYear } from "../shared/rentalCounting";
import { takeDocumentIds } from "../services/documents/documentService";
import { assertReferencesOwned } from "../utils/ownedReferences";
import logger from "../utils/logger";
import { rentalListSummary } from "../shared/listSummary";

/**
 * Car rentals — one row per rental contract (spec
 * docs/superpowers/specs/2026-10-01-rental-domain-design.md). Enveloped family,
 * as ADR 0001 asks of a new domain. The endpoints stay reachable whatever the
 * user's domain toggle says; the toggle hides the UI, it is not an
 * authorisation boundary (as rail).
 */

export { RENTAL_INCLUDE };

const DEFAULT_LIMIT = 100;

const router = Router();
router.use(authenticate);
// Method-aware: GET passes through, so read-only tokens keep read access.
router.use(requireWriteScope);

const requireUser = (req: AuthRequest): string => {
  if (!req.userId) throw new AppError("Not authenticated", 401);
  return req.userId;
};

/**
 * A refused write body as a stable code plus the first offending field — the
 * form maps both to its own sentence in the reader's language.
 */
function invalidInput(error: z.ZodError): AppError | z.ZodError {
  // A time-model refusal (an offset-less deadline) keeps its 422 and its own
  // code — the error handler reads it off the ZodError (ADR 0002).
  if (zodTimeIssue(error)) return error;
  const field = error.issues[0]?.path[0];
  return new AppError(
    error.message,
    400,
    "RENTAL_INVALID_INPUT",
    typeof field === "string" ? field : undefined
  );
}

function refuseStrayFold(body: unknown): void {
  const key = strayFoldKey(body);
  if (key) throw new AppError(`Unknown field ${key}`, 400, "RENTAL_INVALID_INPUT", key);
}

/** A roadtrip the caller owns — a stranger's roadtrip, or a day tour, is not one (AUD-038). */
async function assertRoadtripOwned(
  userId: string,
  routeId: string | null | undefined
): Promise<void> {
  if (!routeId) return;
  const route = await prisma.tripRoute.findFirst({
    where: { id: routeId, userId, kind: "roadtrip" },
    select: { id: true },
  });
  if (!route) throw new AppError("Roadtrip not found", 404, "RENTAL_ROADTRIP_NOT_FOUND", "routeId");
}

/**
 * The rentals picked up in `year` on their pickup station's calendar. The
 * year is derived per row, so it cannot be one SQL range: the widest UTC
 * window any zone could put in that year is read, the rule picks the rows
 * (`services/transport/localYear`).
 */
async function idsPickedUpInYear(userId: string, year: number, month?: number): Promise<string[]> {
  const fetchRows = (window: UtcWindow) =>
    prisma.rentalBooking.findMany({
      where: { userId, pickupTime: window },
      select: { id: true, pickupTime: true, pickupTimezone: true },
    });
  // `?month=` (a statistics year card): the same local day the year rule reads, cut to the month.
  if (month !== undefined) {
    return idsInLocalMonth(year, month, fetchRows, (r) => localDay(r.pickupTime, r.pickupTimezone));
  }
  return idsInLocalYear(year, fetchRows, (r) => rentalYear(r));
}

const SEARCH_FIELDS = [
  "provider",
  "broker",
  "confirmationNumber",
  "brokerReference",
  "pickupStationName",
  "returnStationName",
  "vehicleClass",
  "vehicleExample",
  "vehicleDriven",
  "licensePlate",
] as const;

async function buildWhere(
  query: RentalQueryInput,
  userId: string
): Promise<Prisma.RentalBookingWhereInput> {
  const statuses = query.status === undefined ? undefined : [query.status].flat();
  const q = query.q;
  return {
    userId,
    ...(statuses && { status: { in: statuses } }),
    ...(query.tripId && { tripId: query.tripId }),
    ...(query.provider && { provider: { equals: query.provider, mode: "insensitive" as const } }),
    ...(query.year !== undefined && {
      id: { in: await idsPickedUpInYear(userId, query.year, query.month) },
    }),
    ...(q && {
      OR: SEARCH_FIELDS.map((field) => ({
        [field]: { contains: q, mode: "insensitive" as const },
      })),
    }),
  };
}

// One page of the logbook; `id` breaks ties so a page boundary never skips or repeats a row.
router.get("/", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    const parsed = rentalQuerySchema.safeParse(req.query);
    if (!parsed.success) throw new AppError(parsed.error.message, 400, "RENTAL_INVALID_QUERY");
    const query = parsed.data;
    const limit = query.limit ?? DEFAULT_LIMIT;
    const offset = query.offset ?? 0;
    const where = await buildWhere(query, userId);
    const column = query.sort === "created" ? "createdAt" : "pickupTime";
    res.json(
      await readLogbookPage(
        {
          count: () => prisma.rentalBooking.count({ where }),
          page: () =>
            prisma.rentalBooking.findMany({
              where,
              include: RENTAL_INCLUDE,
              orderBy: [{ [column]: query.order }, { id: query.order }],
              take: limit,
              skip: offset,
            }),
          // The summary strip counts the whole filtered list, not this page.
          summarised: () =>
            prisma.rentalBooking.findMany({
              where,
              select: {
                provider: true,
                status: true,
                pickupTime: true,
                returnTime: true,
                pickupTimezone: true,
                returnTimezone: true,
              },
            }),
        },
        { limit, offset, mapRow: withRentalReadFields, summarise: rentalListSummary }
      )
    );
  } catch (err) {
    next(err);
  }
});

router.get("/:id", async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const userId = requireUser(req);
    const rental = await prisma.rentalBooking.findFirst({
      where: { id: req.params.id, userId },
      include: RENTAL_INCLUDE,
    });
    if (!rental) throw new AppError("Rental not found", 404, "RENTAL_NOT_FOUND");
    res.json({ success: true, data: withRentalReadFields(rental) });
  } catch (err) {
    next(err);
  }
});

router.post(
  "/",
  rentalCreationLimiter,
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    try {
      const userId = requireUser(req);
      refuseStrayFold(req.body);
      const parsed = createRentalSchema.safeParse(req.body);
      if (!parsed.success) throw invalidInput(parsed.error);
      const input = parsed.data;
      // Prisma proves a trip EXISTS, never whose it is (AUD-038).
      await assertReferencesOwned(userId, { tripId: input.tripId });
      await assertRoadtripOwned(userId, input.routeId);
      const documentIds = await takeDocumentIds(userId, req.body);

      const rental = await createRentalRow(userId, input, {
        manual: true,
        viaToken: Boolean(req.apiToken),
        documentIds,
      });
      logger.info({ operation: "rental_create", rentalBookingId: rental.id, userId });
      res.status(201).json({ success: true, data: withRentalReadFields(rental) });
    } catch (err) {
      next(err);
    }
  }
);

export async function updateRentalHandler(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const userId = requireUser(req);
    const existing = await prisma.rentalBooking.findFirst({ where: { id: req.params.id, userId } });
    if (!existing) throw new AppError("Rental not found", 404, "RENTAL_NOT_FOUND");
    refuseStrayFold(req.body);
    const parsed = updateRentalSchema.safeParse(req.body);
    if (!parsed.success) throw invalidInput(parsed.error);
    const input = parsed.data;
    await assertReferencesOwned(userId, { tripId: input.tripId });
    await assertRoadtripOwned(userId, input.routeId);

    const rental = await updateRentalRow(userId, existing, input, {
      manual: true,
      viaToken: Boolean(req.apiToken),
    });
    res.json({ success: true, data: withRentalReadFields(rental) });
  } catch (err) {
    next(err);
  }
}

router.patch("/:id", updateRentalHandler);

export async function deleteRentalHandler(req: AuthRequest, res: Response, next: NextFunction) {
  try {
    const userId = requireUser(req);
    await deleteTransportEntry(
      {
        shareType: "rental",
        find: (id, owner) =>
          prisma.rentalBooking.findFirst({
            where: { id, userId: owner },
            select: { id: true, tripId: true },
          }),
        notFound: () => new AppError("Rental not found", 404, "RENTAL_NOT_FOUND"),
        remove: async (tx, id) => {
          // share-exempt: deleteTransportEntry propagates the removal
          await tx.rentalBooking.delete({ where: { id } });
          return true;
        },
      },
      req.params.id,
      userId
    );
    res.status(204).send();
  } catch (err) {
    next(err);
  }
}

router.delete("/:id", deleteRentalHandler);

export default router;
