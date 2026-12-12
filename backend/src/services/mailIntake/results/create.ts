/**
 * `create` and its undo for the kinds the server can create from a parsed mail (spec
 * 2026-11-30-mail-import-results, footnote 1): flight and lodging here, rail, rental, cruise,
 * ferry and place in `createKinds.ts`. Flight and lodging go through the paths the
 * clients use — the flight create handler (duplicate and re-import checks, share propagation,
 * document filing in the create's transaction) and the lodging import preview + commit (house
 * matching, stay dedupe) — so nothing here is a second implementation of either.
 */
import { prisma } from "../../../db";
import { AppError } from "../../../middleware/errorHandler";
import { createFlightHandler } from "../../../routes/flights/create";
import { deleteFlightHandler } from "../../../routes/flights/remove";
import { commitRowSchema } from "../../../schemas/lodgingImport";
import type { LodgingImportCandidate } from "../../../schemas/lodgingImport";
import { linkDocuments } from "../../documents/documentService";
import { buildLodgingPreviewRows } from "../../lodging/lodgingImportPreview";
import { commitLodgingImport } from "../../lodging/lodgingImportCommit";
import { revertLodgingImportBatch } from "../../lodging/lodgingImportBatches";
import { updateStayRecord } from "../../lodging/stayWrites";
import { fillTripDatesFromSegments } from "../../tripStatusService";
import { callHandler } from "./internalCall";
import { revertImportBatch } from "../../importBatchService";
import { AlreadyRecorded, createKind, type KindUndo } from "./createKinds";
import { deleteEntries, updatedAtOf } from "./entryWrites";
import type { EntryRefView } from "./view";
import { typedTripDays } from "../../timeModel/tripColumns";

export { AlreadyRecorded };

export interface Created {
  entry: EntryRefView;
  /** What undo needs: the flights created, or the lodging import batch. */
  undo:
    | { kind: "deleteFlights"; ids: string[]; stamps?: Record<string, string> }
    | { kind: "revertLodging"; batchId: string; stayId: string; stamps?: Record<string, string> }
    | KindUndo;
}

type Obj = Record<string, unknown>;
const list = (v: unknown): Obj[] =>
  Array.isArray(v) ? v.filter((x): x is Obj => !!x && typeof x === "object") : [];
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const minute = (v: unknown): string | null => {
  const s = str(v);
  return s && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s) ? s.slice(0, 16) : null;
};

async function airport(iata: string | null) {
  if (!iata) return null;
  const row = await prisma.airport.findFirst({
    where: { iata: iata.toUpperCase(), isClosed: false },
    select: { iata: true, name: true, lat: true, lon: true },
  });
  return row ? { iata: row.iata, name: row.name, lat: row.lat, lon: row.lon } : null;
}

async function flightBody(segment: Obj, tripId: string | null) {
  const [dep, arr] = await Promise.all([
    airport(str(segment["departureCode"])),
    airport(str(segment["arrivalCode"])),
  ]);
  if (!dep || !arr) {
    throw new AppError(
      "The mail names an airport the catalogue does not know",
      409,
      "MAIL_RESULT_ACTION_NOT_ALLOWED",
      "airport"
    );
  }
  return {
    flightNumber: str(segment["flightNumber"]),
    airline: str(segment["airline"]),
    departure: dep,
    arrival: arr,
    departureLocal: minute(segment["departureTime"]),
    arrivalLocal: minute(segment["arrivalTime"]),
    bookingReference: str(segment["bookingReference"]) ?? str(segment["pnr"]),
    seatNumber: str(segment["seat"]),
    dataSource: "email_import",
    ...(tripId ? { tripId } : {}),
  };
}

async function createFlights(
  userId: string,
  payload: Obj,
  documentId: string | null,
  tripId: string | null
): Promise<Created> {
  const segments = list(payload["flights"]);
  if (segments.length === 0) {
    throw new AppError("The mail holds no flight", 409, "MAIL_RESULT_ACTION_NOT_ALLOWED");
  }
  const bodies = await Promise.all(segments.map((s) => flightBody(s, tripId)));
  const created: string[] = [];
  let first: EntryRefView | null = null;
  try {
    first = await createSegments(userId, bodies, documentId, created);
  } catch (error) {
    // All segments or none: a half-made booking would be left without an undo.
    await deleteFlights(userId, created);
    throw error;
  }
  if (tripId) await fillTripDatesFromSegments(tripId);
  return {
    entry: first,
    undo: { kind: "deleteFlights", ids: created, stamps: await flightStamps(userId, created) },
  };
}

async function deleteFlights(userId: string, ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    const answer = await callHandler(deleteFlightHandler, { userId, params: { id } });
    if (answer.status >= 400) throw new AppError("The flight could not be removed", answer.status);
  }
}

/** Each created entry's `updatedAt` once the action is done: undo refuses after a later edit. */
async function flightStamps(userId: string, ids: readonly string[]) {
  const rows = await prisma.flight.findMany({
    where: { userId, id: { in: [...ids] } },
    select: { id: true, updatedAt: true },
  });
  return Object.fromEntries(rows.map((r) => [r.id, r.updatedAt.toISOString()]));
}

async function createSegments(
  userId: string,
  bodies: Array<Awaited<ReturnType<typeof flightBody>>>,
  documentId: string | null,
  created: string[]
): Promise<EntryRefView> {
  let first: EntryRefView | null = null;
  for (const [index, body] of bodies.entries()) {
    const withDocument = index === 0 && documentId ? { ...body, documentIds: [documentId] } : body;
    const answer = await callHandler(createFlightHandler, { userId, body: withDocument });
    const flight = (answer.body["flight"] ?? null) as { id?: string } | null;
    const existing = (answer.body["data"] ?? answer.body["existingFlight"] ?? null) as {
      id?: string;
    } | null;
    if (answer.status === 409 && existing?.id) {
      // The first segment already exists: the booking is recorded, nothing is created.
      if (index === 0) throw new AlreadyRecorded({ type: "flight", id: existing.id });
      continue;
    }
    if (!flight?.id) {
      throw new AppError(
        "The flight could not be created",
        answer.status >= 400 ? answer.status : 500
      );
    }
    if (answer.status === 201) created.push(flight.id);
    first ??= { type: "flight", id: flight.id };
  }
  return first!;
}

async function createStay(
  userId: string,
  payload: Obj,
  documentId: string | null,
  tripId: string | null
): Promise<Created> {
  const candidates = list(payload["candidates"]) as unknown as LodgingImportCandidate[];
  if (candidates.length === 0) {
    throw new AppError("The mail holds no stay", 409, "MAIL_RESULT_ACTION_NOT_ALLOWED");
  }
  // One stay per result: a mail with several is finished in the import dialog, never cut short.
  if (candidates.length > 1) {
    throw new AppError("The mail holds several stays", 409, "MAIL_RESULT_ACTION_NOT_ALLOWED");
  }
  const { rows } = await buildLodgingPreviewRows(userId, [candidates[0]]);
  const row = rows[0];
  if (row.matchedStayId) {
    const stay = await prisma.lodgingStay.findFirst({
      where: { id: row.matchedStayId, userId },
      select: { id: true, lodgingId: true },
    });
    if (stay)
      throw new AlreadyRecorded({ type: "lodgingStay", id: stay.id, parentId: stay.lodgingId });
  }
  // Only a house matched by its reference or by name and city is reused; a guess is a new house.
  const sureHouse = ["lodging_exact_ref", "lodging_name_city"].includes(row.lodgingDedupeHint);
  const commitRow = commitRowSchema.parse({
    sourceRowIndex: row.sourceRowIndex,
    action: "create",
    matchedLodgingId: sureHouse ? row.matchedLodgingId : null,
    matchedStayId: null,
    lodging: row.lodging,
    lodgingName: row.lodgingName ?? null,
    stay: row.stay,
  });
  const result = await commitLodgingImport(userId, "email", null, [commitRow]);
  const ref = result.createdStayRefs[0];
  if (!ref) throw new AppError("The stay could not be created", 500);
  if (documentId)
    await linkDocuments(userId, [documentId], { type: "lodgingStay", id: ref.stayId });
  if (tripId) {
    const stay = await prisma.lodgingStay.findUniqueOrThrow({ where: { id: ref.stayId } });
    await updateStayRecord(userId, stay, { tripId }, "machine");
  }
  return {
    entry: { type: "lodgingStay", id: ref.stayId, parentId: ref.lodgingId },
    undo: {
      kind: "revertLodging",
      batchId: result.batchId,
      stayId: ref.stayId,
      stamps: {
        [ref.stayId]: (
          await prisma.lodgingStay.findUniqueOrThrow({ where: { id: ref.stayId } })
        ).updatedAt.toISOString(),
      },
    },
  };
}

export async function resolveTrip(
  userId: string,
  body: { tripId?: string; newTrip?: { name: string } },
  facts: { startDate: string | null; endDate: string | null }
): Promise<string | null> {
  if (body.tripId) {
    const trip = await prisma.trip.findFirst({
      where: { id: body.tripId, userId },
      select: { id: true },
    });
    if (!trip) throw new AppError("Trip not found", 404, "TRIP_NOT_FOUND");
    return trip.id;
  }
  if (!body.newTrip) return null;
  const day = (d: string | null) => (d ? new Date(`${d}T00:00:00.000Z`) : null);
  const trip = await prisma.trip.create({
    data: {
      userId,
      name: body.newTrip.name,
      startDate: day(facts.startDate),
      endDate: day(facts.endDate ?? facts.startDate),
      // The typed day columns next to the anchors (ADR 0002): a mail names days, not places.
      ...typedTripDays({
        startDate: day(facts.startDate),
        endDate: day(facts.endDate ?? facts.startDate),
      }),
    },
    select: { id: true },
  });
  return trip.id;
}

export async function createFromPayload(
  userId: string,
  kind: string,
  payload: unknown,
  documentId: string | null,
  tripId: string | null
): Promise<Created> {
  const body = (payload ?? {}) as Obj;
  if (kind === "flight") return createFlights(userId, body, documentId, tripId);
  if (kind === "lodging") return createStay(userId, body, documentId, tripId);
  return createKind(userId, kind, body, documentId, tripId);
}

/** Undoes a create, unless the user edited what it made since: then nothing is deleted. */
export async function undoCreate(
  userId: string,
  undo: Created["undo"],
  resolvedAt: Date
): Promise<void> {
  // Older undo data has no stamps: then the action's own time is the bound.
  const edited = (id: string, updatedAt: Date) =>
    updatedAt.getTime() > Date.parse(undo.stamps?.[id] ?? resolvedAt.toISOString());
  if (undo.kind === "deleteFlights") {
    const flights = await prisma.flight.findMany({
      where: { userId, id: { in: undo.ids } },
      select: { id: true, updatedAt: true },
    });
    if (flights.some((f) => edited(f.id, f.updatedAt))) {
      throw new AppError("The entry was edited since", 409, "MAIL_UNDO_STALE");
    }
    await deleteFlights(
      userId,
      flights.map((f) => f.id)
    );
    return;
  }
  if (undo.kind === "deleteEntries" || undo.kind === "revertPlaces") {
    const now =
      undo.kind === "deleteEntries"
        ? await updatedAtOf(userId, undo.type, undo.ids)
        : {
            ...(await updatedAtOf(userId, "place", [undo.placeId])),
            ...(await updatedAtOf(userId, "placeVisit", [undo.visitId])),
          };
    // A visit added to the created place since is not the action's: reverting the batch would
    // delete it with the place.
    const laterVisits =
      undo.kind === "revertPlaces"
        ? await prisma.placeVisit.count({
            where: { placeId: undo.placeId, id: { not: undo.visitId } },
          })
        : 0;
    if (laterVisits > 0 || Object.entries(now).some(([id, at]) => edited(id, new Date(at)))) {
      throw new AppError("The entry was edited since", 409, "MAIL_UNDO_STALE");
    }
    if (undo.kind === "deleteEntries") await deleteEntries(userId, undo.type, undo.ids);
    else await revertImportBatch(userId, undo.batchId);
    return;
  }
  const stay = await prisma.lodgingStay.findFirst({
    where: { userId, id: undo.stayId },
    select: { updatedAt: true },
  });
  if (stay && edited(undo.stayId, stay.updatedAt)) {
    throw new AppError("The entry was edited since", 409, "MAIL_UNDO_STALE");
  }
  await revertLodgingImportBatch(userId, undo.batchId);
}
