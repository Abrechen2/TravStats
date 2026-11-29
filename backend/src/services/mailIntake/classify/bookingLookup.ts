/**
 * The existing booking a mail's labelled reference points at — the match a change,
 * cancellation or pre-arrival mail needs before it may touch anything, and the duplicate check
 * of a confirmation. Exact references only (normalised: case, spaces, dashes and dots do not count): a brand and a date near an
 * entry is a hint for the scan list, never enough to attach a document or propose an update.
 */
import { prisma } from "../../../db";
import { Prisma } from "../../../prisma";
import type { EntryRef } from "../../documents/documentLinks";

/** An entry plus, for a stay, the lodging whose page shows it. */
export type MatchedEntry = EntryRef & { parentId?: string };

/** A reference for matching: upper case, without spaces, dashes or dots ("AB-12 345" = "AB12345"). */
export function normalizeReference(value: string): string {
  return value.replace(/[\s.\-]+/g, "").toUpperCase();
}

/**
 * Where references live. Identifiers are fixed here, never user input; the stored side is
 * normalised in SQL exactly like `normalizeReference`, so both spellings meet.
 */
const TABLES: ReadonlyArray<{
  type: EntryRef["type"];
  table: string;
  columns: readonly string[];
  parent?: string;
}> = [
  { type: "flight", table: "flights", columns: ["booking_reference"] },
  {
    type: "lodgingStay",
    table: "lodging_stays",
    columns: ["booking_reference"],
    parent: "lodging_id",
  },
  { type: "railJourney", table: "rail_journeys", columns: ["booking_reference"] },
  { type: "cruise", table: "cruises", columns: ["booking_reference"] },
  {
    type: "rentalBooking",
    table: "rental_bookings",
    columns: ["confirmation_number", "broker_reference"],
  },
  { type: "busJourney", table: "bus_journeys", columns: ["booking_reference"] },
  {
    type: "ferryJourney",
    table: "ferry_journeys",
    columns: ["booking_reference", "ticket_reference"],
  },
];

const normalizedColumn = (column: string) =>
  Prisma.raw(`upper(regexp_replace(${column}, '[[:space:].-]', '', 'g'))`);

export async function findBookingByReference(
  userId: string,
  keys: readonly string[]
): Promise<MatchedEntry | null> {
  const wanted = [...new Set(keys.map(normalizeReference))].filter((k) => k.length >= 5);
  if (wanted.length === 0) return null;
  for (const { type, table, columns, parent } of TABLES) {
    const match = Prisma.join(
      columns.map((c) => Prisma.sql`${normalizedColumn(c)} = ANY(${wanted}::text[])`),
      " OR "
    );
    const rows = await prisma.$queryRaw<Array<{ id: string; parent_id: string | null }>>`
      SELECT id, ${Prisma.raw(parent ?? "NULL")} AS parent_id
      FROM ${Prisma.raw(table)}
      WHERE user_id = ${userId} AND (${match})
      LIMIT 1`;
    if (rows[0]) {
      return {
        type,
        id: rows[0].id,
        ...(rows[0].parent_id ? { parentId: rows[0].parent_id } : {}),
      };
    }
  }
  return null;
}
