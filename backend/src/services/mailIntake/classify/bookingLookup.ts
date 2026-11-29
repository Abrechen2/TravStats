/**
 * The existing booking a mail's labelled reference points at — the match a change,
 * cancellation or pre-arrival mail needs before it may touch anything, and the duplicate check
 * of a confirmation. Exact references only (case-insensitive): a brand and a date near an
 * entry is a hint for the scan list, never enough to attach a document or propose an update.
 */
import { prisma } from "../../../db";
import type { EntryRef } from "../../documents/documentLinks";

/** An entry plus, for a stay, the lodging whose page shows it. */
export type MatchedEntry = EntryRef & { parentId?: string };

/** "XK-7Q 2P" and "XK7Q2P" are the same reference: compare both spellings. */
function spellings(keys: readonly string[]): string[] {
  return [...new Set(keys.flatMap((k) => [k.trim(), k.replace(/[\s-]+/g, "")]))].filter(
    (k) => k.length >= 5
  );
}

export async function findBookingByReference(
  userId: string,
  keys: readonly string[]
): Promise<MatchedEntry | null> {
  if (keys.length === 0) return null;
  const ref = { in: spellings(keys), mode: "insensitive" as const };
  const lookups: Array<() => Promise<MatchedEntry | null>> = [
    async () => {
      const row = await prisma.flight.findFirst({
        where: { userId, bookingReference: ref },
        select: { id: true },
      });
      return row ? { type: "flight", id: row.id } : null;
    },
    async () => {
      const row = await prisma.lodgingStay.findFirst({
        where: { userId, bookingReference: ref },
        select: { id: true, lodgingId: true },
      });
      return row ? { type: "lodgingStay", id: row.id, parentId: row.lodgingId } : null;
    },
    async () => {
      const row = await prisma.railJourney.findFirst({
        where: { userId, bookingReference: ref },
        select: { id: true },
      });
      return row ? { type: "railJourney", id: row.id } : null;
    },
    async () => {
      const row = await prisma.cruise.findFirst({
        where: { userId, bookingReference: ref },
        select: { id: true },
      });
      return row ? { type: "cruise", id: row.id } : null;
    },
    async () => {
      const row = await prisma.rentalBooking.findFirst({
        where: { userId, OR: [{ confirmationNumber: ref }, { brokerReference: ref }] },
        select: { id: true },
      });
      return row ? { type: "rentalBooking", id: row.id } : null;
    },
    async () => {
      const row = await prisma.busJourney.findFirst({
        where: { userId, bookingReference: ref },
        select: { id: true },
      });
      return row ? { type: "busJourney", id: row.id } : null;
    },
    async () => {
      const row = await prisma.ferryJourney.findFirst({
        where: { userId, OR: [{ bookingReference: ref }, { ticketReference: ref }] },
        select: { id: true },
      });
      return row ? { type: "ferryJourney", id: row.id } : null;
    },
  ];
  for (const lookup of lookups) {
    const hit = await lookup();
    if (hit) return hit;
  }
  return null;
}
