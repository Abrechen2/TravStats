/**
 * Changing and removing the entries a mail import result made or changed, per entry type, through
 * the route handlers the clients use (validation, share propagation, trip re-derivation stay in
 * one place). Used by `create`'s undo and by `applyUpdate` / `applyCancellation`.
 */
import { prisma } from "../../../db";
import { AppError } from "../../../middleware/errorHandler";
import { deleteCruiseHandler, updateCruiseHandler } from "../../../routes/cruises";
import { deleteFerryHandler, updateFerryHandler } from "../../../routes/ferry";
import { deleteRailHandler, updateRailHandler } from "../../../routes/rail";
import { deleteRentalHandler, updateRentalHandler } from "../../../routes/rental";
import { callHandler } from "./internalCall";

type Handler = Parameters<typeof callHandler>[0];

/** The transport entry types created and changed here beyond flight and stay. */
const HANDLERS: Readonly<Record<string, { update: Handler; remove: Handler }>> = {
  railJourney: { update: updateRailHandler, remove: deleteRailHandler },
  ferryJourney: { update: updateFerryHandler, remove: deleteFerryHandler },
  rentalBooking: { update: updateRentalHandler, remove: deleteRentalHandler },
  cruise: { update: updateCruiseHandler, remove: deleteCruiseHandler },
};

/** The statuses a client may write; a derived one (completed, in progress) is written as scheduled. */
const WRITE_STATUSES: Readonly<Record<string, readonly string[]>> = {
  railJourney: ["scheduled", "cancelled"],
  ferryJourney: ["scheduled", "cancelled"],
  rentalBooking: ["scheduled", "cancelled"],
  cruise: ["scheduled", "completed", "cancelled", "historical"],
};

export const hasEntryWrites = (type: string): boolean => type in HANDLERS;

function handlersOf(type: string) {
  const handlers = HANDLERS[type];
  if (!handlers) {
    throw new AppError("This entry cannot be changed here", 409, "MAIL_RESULT_ACTION_NOT_ALLOWED");
  }
  return handlers;
}

/** Writes the named fields onto one entry, as a partial update through its PATCH handler. */
export async function updateEntry(
  userId: string,
  type: string,
  id: string,
  values: Record<string, string | null>
): Promise<void> {
  const body: Record<string, string | null> = { ...values };
  if (typeof body["status"] === "string" && !WRITE_STATUSES[type]?.includes(body["status"])) {
    body["status"] = "scheduled";
  }
  const answer = await callHandler(handlersOf(type).update, { userId, params: { id }, body });
  if (answer.status >= 400) throw new AppError("The entry could not be changed", answer.status);
}

/** Removes entries through their DELETE handler; one already gone counts as removed. */
export async function deleteEntries(
  userId: string,
  type: string,
  ids: readonly string[]
): Promise<void> {
  const { remove } = handlersOf(type);
  for (const id of ids) {
    try {
      const answer = await callHandler(remove, { userId, params: { id } });
      if (answer.status >= 400 && answer.status !== 404) {
        throw new AppError("The entry could not be removed", answer.status);
      }
    } catch (error) {
      if (error instanceof AppError && error.statusCode === 404) continue;
      throw error;
    }
  }
}

/** Each entry's `updatedAt`, by id: undo refuses once the user edited what an action made. */
export async function updatedAtOf(
  userId: string,
  type: string,
  ids: readonly string[]
): Promise<Record<string, string>> {
  const where = { userId, id: { in: [...ids] } };
  const select = { id: true, updatedAt: true } as const;
  const rows = await (async () => {
    switch (type) {
      case "railJourney":
        return prisma.railJourney.findMany({ where, select });
      case "ferryJourney":
        return prisma.ferryJourney.findMany({ where, select });
      case "rentalBooking":
        return prisma.rentalBooking.findMany({ where, select });
      case "cruise":
        return prisma.cruise.findMany({ where, select });
      case "placeVisit":
        return prisma.placeVisit.findMany({ where, select });
      case "place":
        return prisma.place.findMany({ where, select });
      default:
        return [];
    }
  })();
  return Object.fromEntries(rows.map((r) => [r.id, r.updatedAt.toISOString()]));
}
