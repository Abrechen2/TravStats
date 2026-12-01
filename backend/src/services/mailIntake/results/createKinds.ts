/**
 * `create` for rail, rental, cruise, ferry and place (activity) results — the kinds beyond
 * flight and lodging (spec 2026-11-30-mail-import-results, "As built (rc.59)"). Each goes
 * through the create path its import dialog uses: the rail and ferry create handlers, the rental
 * import's `applyConfirmation`, the cruise create handler, and the place import preview + commit.
 *
 * Nothing is guessed. A station without a position, a reservation-only rail document, a mail
 * holding several bookings: the answer is `MAIL_RESULT_ACTION_NOT_ALLOWED` naming the field, and
 * the import dialog finishes it. A booking with several legs or crossings is created all or none.
 */
import { prisma } from "../../../db";
import { AppError } from "../../../middleware/errorHandler";
import { createCruiseHandler } from "../../../routes/cruises";
import { createFerryHandler } from "../../../routes/ferry";
import { createRailRideOnce } from "../../../routes/rail";
import { placeImportCandidateSchema } from "../../../schemas/placeImport";
import { rentalImportSchema } from "../../../schemas/rentalImport";
import { applyConfirmation } from "../../rental/rentalImport";
import { previewPlaceImport } from "../../places/placeImportPreview";
import { commitPlaceImport } from "../../places/placeImportCommit";
import { callHandler } from "./internalCall";
import { extractFacts } from "./extract";
import { findExisting } from "./match";
import { deleteEntries, updatedAtOf } from "./entryWrites";
import type { EntryRefView } from "./view";

type Obj = Record<string, unknown>;

/** What undo needs for these kinds: the entries made, or the place import batch. */
export type KindUndo =
  | { kind: "deleteEntries"; type: string; ids: string[]; stamps: Record<string, string> }
  | {
      kind: "revertPlaces";
      batchId: string;
      placeId: string;
      visitId: string;
      stamps: Record<string, string>;
    };

export interface KindCreated {
  entry: EntryRefView;
  undo: KindUndo;
}

/** The re-check's answer from inside a create: the booking is recorded, nothing was written. */
export class AlreadyRecorded extends Error {
  constructor(readonly entry: EntryRefView) {
    super("already recorded");
  }
}

const obj = (v: unknown): Obj | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null;
const list = (v: unknown): Obj[] =>
  Array.isArray(v) ? v.map(obj).filter((x): x is Obj => x !== null) : [];
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Refused with the field to finish in the import dialog. */
const notHere = (message: string, field: string): AppError =>
  new AppError(message, 409, "MAIL_RESULT_ACTION_NOT_ALLOWED", field);

const onlyOne = (rows: Obj[], what: string): Obj => {
  if (rows.length === 0) throw notHere(`The mail holds no ${what}`, what);
  if (rows.length > 1) throw notHere(`The mail holds several ${what}s`, what);
  return rows[0];
};

/** Created one by one, all or none: on a failure the ones made are removed again. */
async function allOrNone(
  userId: string,
  type: string,
  steps: number,
  createStep: (index: number, previousId: string | null) => Promise<string>
): Promise<KindCreated> {
  const created: string[] = [];
  try {
    for (let index = 0; index < steps; index++) {
      created.push(await createStep(index, created[index - 1] ?? null));
    }
  } catch (error) {
    await deleteEntries(userId, type, created);
    throw error;
  }
  return {
    entry: { type, id: created[0] },
    undo: {
      kind: "deleteEntries",
      type,
      ids: created,
      stamps: await updatedAtOf(userId, type, created),
    },
  };
}

const withDocument = (index: number, documentId: string | null) =>
  index === 0 && documentId ? { documentIds: [documentId] } : {};

// ── rail ────────────────────────────────────────────────────────────────────

function railStation(value: unknown): Obj {
  const s = obj(value) ?? {};
  const lat = num(s["lat"]);
  const lon = num(s["lon"]);
  const name = str(s["name"]) ?? str(s["printedName"]);
  if (lat === null || lon === null || !name) {
    throw notHere("A station of the ticket has no position", "station");
  }
  return {
    stationId: num(s["stationId"]),
    name,
    code: str(s["code"]),
    lat,
    lon,
    country: str(s["country"]),
  };
}

async function createRail(
  userId: string,
  payload: Obj,
  documentId: string | null,
  tripId: string | null
): Promise<KindCreated> {
  const booking = onlyOne(list(payload["bookings"]), "booking");
  if (booking["documentKind"] === "reservation") {
    throw notHere("A seat reservation adds to journeys; it makes none", "reservation");
  }
  const legs = list(booking["legs"]);
  if (legs.length === 0) throw notHere("The ticket holds no journey", "booking");
  // A bus, tram or ferry leg of a connection is decided in the import dialog.
  if (legs.some((leg) => obj(leg["transit"]) && obj(leg["transit"])?.["mode"] !== "rail")) {
    throw notHere("The ticket holds a leg that is not a train", "transit");
  }
  const duplicate = str(legs[0]["duplicateOf"]);
  if (duplicate) throw new AlreadyRecorded({ type: "railJourney", id: duplicate });
  const bodies = legs.map((leg, index) => ({
    operator: str(booking["operator"]),
    trainCategory: str(leg["trainCategory"]),
    trainNumber: str(leg["trainNumber"]),
    departureStation: railStation(leg["departureStation"]),
    arrivalStation: railStation(leg["arrivalStation"]),
    departureLocal: str(leg["departureLocal"]),
    arrivalLocal: str(leg["arrivalLocal"]),
    travelClass: str(booking["travelClass"]),
    coach: str(leg["coach"]),
    seat: str(leg["seat"]),
    bookingReference: str(booking["bookingReference"]),
    // The ticket's total belongs to the booking once, never to every leg.
    price: index === 0 ? num(booking["price"]) : null,
    currency: str(booking["currency"]) ?? "EUR",
    status: "scheduled",
    notes: str(booking["tariff"]),
    tripId,
    ...(booking["source"] === "flight-booking" ? { railAndFly: false } : {}),
  }));
  return allOrNone(userId, "railJourney", bodies.length, async (index, previousId) => {
    const body = {
      ...bodies[index],
      ...withDocument(index, documentId),
      ...(previousId ? { connectsFrom: previousId } : {}),
    };
    const { result } = await createRailRideOnce(userId, body, null);
    const id = (result.data as { id?: string } | undefined)?.id;
    if (!id) throw new AppError("The journey could not be created", 500);
    return id;
  });
}

// ── rental ──────────────────────────────────────────────────────────────────

async function createRental(
  userId: string,
  payload: Obj,
  documentId: string | null,
  tripId: string | null
): Promise<KindCreated> {
  const candidate = onlyOne(list(payload["candidates"]), "rental");
  const existing = str(candidate["existingId"]);
  if (existing) throw new AlreadyRecorded({ type: "rentalBooking", id: existing });
  if (candidate["kind"] !== "confirmation" || !obj(candidate["input"])) {
    throw notHere("Only a booking confirmation creates a rental", "kind");
  }
  const stations = obj(candidate["stations"]);
  const placed = (s: unknown) => ["resolved", "geocoded"].includes(String(obj(s)?.["status"]));
  if (stations && (!placed(stations["pickup"]) || !placed(stations["return"]))) {
    throw notHere("A station of the booking is not placed", "station");
  }
  const parsed = rentalImportSchema.safeParse({
    kind: "confirmation",
    input: { ...obj(candidate["input"]), ...(tripId ? { tripId } : {}) },
  });
  if (!parsed.success || parsed.data.kind !== "confirmation") {
    throw notHere("The booking needs a look in the import dialog", "input");
  }
  // The rental import updates a booking it finds by number; a create must never do that. The
  // number is looked up again right before (the result's evaluation may be old).
  const number = parsed.data.input.confirmationNumber;
  if (number) {
    const held = await findExisting(userId, {
      ...extractFacts(payload),
      kind: "rental",
      bookingReference: number,
    });
    if (held) throw new AlreadyRecorded(held.entry);
  }
  const { outcome, row } = await applyConfirmation(
    userId,
    parsed.data.input,
    null,
    documentId ? [documentId] : []
  );
  if (outcome !== "created") throw new AlreadyRecorded({ type: "rentalBooking", id: row.id });
  return {
    entry: { type: "rentalBooking", id: row.id },
    undo: {
      kind: "deleteEntries",
      type: "rentalBooking",
      ids: [row.id],
      stamps: await updatedAtOf(userId, "rentalBooking", [row.id]),
    },
  };
}

// ── cruise ──────────────────────────────────────────────────────────────────

async function createCruise(
  userId: string,
  payload: Obj,
  documentId: string | null,
  tripId: string | null
): Promise<KindCreated> {
  const entry = onlyOne(list(payload["cruises"]), "cruise");
  const input = obj(entry["input"]);
  if (!input) throw notHere("The cruise needs a look in the import dialog", "input");
  let answer;
  try {
    answer = await callHandler(createCruiseHandler, {
      userId,
      body: { ...input, ...(tripId ? { tripId } : {}), ...withDocument(0, documentId) },
    });
  } catch (error) {
    // A reading the create schema refuses (a stop without its zone, …) is finished in the dialog.
    if (error instanceof AppError && error.statusCode >= 500) throw error;
    if (error instanceof AppError || (error as { name?: string })?.name === "ZodError") {
      throw notHere("The cruise needs a look in the import dialog", "input");
    }
    throw error;
  }
  const data = obj(answer.body["data"]);
  const id = str(data?.["id"]);
  if (answer.status === 409 && id) throw new AlreadyRecorded({ type: "cruise", id });
  if (answer.status !== 201 || !id) {
    throw new AppError(
      "The cruise could not be created",
      answer.status >= 400 ? answer.status : 500
    );
  }
  return {
    entry: { type: "cruise", id },
    undo: {
      kind: "deleteEntries",
      type: "cruise",
      ids: [id],
      stamps: await updatedAtOf(userId, "cruise", [id]),
    },
  };
}

// ── ferry ───────────────────────────────────────────────────────────────────

/**
 * A ticket names its ports by name only. A port is placed from the account's own crossings with
 * exactly that name, else from the port catalogue's single row of that name — never geocoded.
 */
async function ferryPort(userId: string, name: string | null): Promise<Obj> {
  if (!name) throw notHere("A crossing names no port", "station");
  const insensitive = { equals: name, mode: "insensitive" as const };
  const [dep, arr] = await Promise.all([
    prisma.ferryJourney.findFirst({
      where: { userId, depStationName: insensitive },
      select: { depStationName: true, depLat: true, depLon: true, depCountry: true },
      orderBy: { departureTime: "desc" },
    }),
    prisma.ferryJourney.findFirst({
      where: { userId, arrStationName: insensitive },
      select: { arrStationName: true, arrLat: true, arrLon: true, arrCountry: true },
      orderBy: { departureTime: "desc" },
    }),
  ]);
  if (dep)
    return { name: dep.depStationName, lat: dep.depLat, lon: dep.depLon, country: dep.depCountry };
  if (arr)
    return { name: arr.arrStationName, lat: arr.arrLat, lon: arr.arrLon, country: arr.arrCountry };
  const ports = await prisma.port.findMany({
    where: { name: insensitive },
    select: { name: true, lat: true, lon: true },
    take: 2,
  });
  if (ports.length === 1) return { name: ports[0].name, lat: ports[0].lat, lon: ports[0].lon };
  throw notHere("A port of the ticket has no position", "station");
}

async function createFerry(
  userId: string,
  payload: Obj,
  documentId: string | null,
  tripId: string | null
): Promise<KindCreated> {
  const ticket = onlyOne(list(payload["tickets"]), "ticket");
  const rides = list(ticket["rides"]);
  if (rides.length === 0) throw notHere("The ticket holds no crossing", "ticket");
  const bodies: Obj[] = [];
  for (const [index, ride] of rides.entries()) {
    const departureLocal = str(ride["departureLocal"]);
    if (!departureLocal) throw notHere("A crossing has no departure time", "departureLocal");
    bodies.push({
      operator: str(ticket["operator"]),
      vesselName: str(ride["vesselName"]),
      departureStation: await ferryPort(userId, str(ride["depName"])),
      arrivalStation: await ferryPort(userId, str(ride["arrName"])),
      departureLocal,
      arrivalLocal: str(ride["arrivalLocal"]),
      bookingReference: str(ticket["bookingReference"]),
      price: index === 0 ? num(ticket["price"]) : null,
      ...(str(ticket["currency"]) ? { currency: str(ticket["currency"]) } : {}),
      status: "scheduled",
      tripId,
    });
  }
  return allOrNone(userId, "ferryJourney", bodies.length, async (index) => {
    const answer = await callHandler(createFerryHandler, {
      userId,
      body: { ...bodies[index], ...withDocument(index, documentId) },
    });
    const id = str(obj(answer.body["data"])?.["id"]);
    if (answer.status >= 400 || !id) {
      throw new AppError(
        "The crossing could not be created",
        answer.status >= 400 ? answer.status : 500
      );
    }
    return id;
  });
}

// ── place (activity) ────────────────────────────────────────────────────────

async function sameDayVisit(userId: string, placeId: string, day: string) {
  const from = new Date(`${day}T00:00:00.000Z`);
  // A day either side: a visit's instant is UTC, the ticket's day is local.
  return prisma.placeVisit.findFirst({
    where: {
      userId,
      placeId,
      visitedAt: {
        gte: new Date(from.getTime() - 86_400_000),
        lt: new Date(from.getTime() + 2 * 86_400_000),
      },
    },
    select: { id: true },
  });
}

async function createPlace(
  userId: string,
  payload: Obj,
  documentId: string | null,
  tripId: string | null
): Promise<KindCreated> {
  const raw = onlyOne(list(payload["candidates"]), "place");
  const parsed = placeImportCandidateSchema.safeParse({
    ...raw,
    sourceRowIndex: 0,
    treatment: "place",
    tripId,
  });
  if (!parsed.success) throw notHere("The place needs a look in the import dialog", "input");
  const row = parsed.data;
  const day = row.visitedAt ? row.visitedAt.slice(0, 10) : null;
  // Without a day there is no visit, and so no entry the ticket could be filed with.
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day))
    throw notHere("The ticket names no day", "visitedAt");
  if (typeof row.lat !== "number" || typeof row.lon !== "number") {
    throw notHere("The place has no position", "position");
  }
  const preview = await previewPlaceImport(userId, [row]);
  const matched = preview.rows[0]?.matchedPlaceId ?? null;
  if (matched) {
    const visit = await sameDayVisit(userId, matched, day);
    if (visit) throw new AlreadyRecorded({ type: "placeVisit", id: visit.id, parentId: matched });
    // The place is known, the visit is not: adding a visit to it is the dialog's choice.
    throw notHere("The place exists already", "place");
  }
  const result = await commitPlaceImport(
    userId,
    "document",
    null,
    [row],
    documentId ? [documentId] : []
  );
  const visit = await prisma.placeVisit.findFirst({
    where: { userId, place: { batchId: result.batchId } },
    select: { id: true, placeId: true },
  });
  if (result.created !== 1 || !visit) {
    throw new AppError("The place could not be created", result.failed.length > 0 ? 422 : 500);
  }
  return {
    entry: { type: "placeVisit", id: visit.id, parentId: visit.placeId },
    undo: {
      kind: "revertPlaces",
      batchId: result.batchId,
      placeId: visit.placeId,
      visitId: visit.id,
      stamps: {
        ...(await updatedAtOf(userId, "place", [visit.placeId])),
        ...(await updatedAtOf(userId, "placeVisit", [visit.id])),
      },
    },
  };
}

const CREATORS: Readonly<
  Record<
    string,
    (
      userId: string,
      payload: Obj,
      documentId: string | null,
      tripId: string | null
    ) => Promise<KindCreated>
  >
> = {
  rail: createRail,
  rental: createRental,
  cruise: createCruise,
  ferry: createFerry,
  place: createPlace,
};

export const KIND_CREATORS: ReadonlySet<string> = new Set(Object.keys(CREATORS));

export function createKind(
  userId: string,
  kind: string,
  payload: Obj,
  documentId: string | null,
  tripId: string | null
): Promise<KindCreated> {
  const creator = CREATORS[kind];
  if (!creator) {
    throw new AppError("This kind cannot be created here", 409, "MAIL_RESULT_ACTION_NOT_ALLOWED");
  }
  return creator(userId, payload, documentId, tripId);
}
