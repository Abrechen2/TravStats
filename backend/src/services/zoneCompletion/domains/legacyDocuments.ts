import { prisma } from "../../../db";
import type { LegacyDocument, SiblingFlight } from "./legacyFlights";

/**
 * The original documents filed on each legacy-tagged flight (a booking mail, a boarding pass):
 * the evidence the account reads beside the two readings. The account's own documents only.
 */
export async function legacyDocuments(
  userId: string,
  flights: ReadonlyArray<{ id: string }>
): Promise<Map<string, LegacyDocument[]>> {
  const out = new Map<string, LegacyDocument[]>();
  if (flights.length === 0) return out;
  const links = await prisma.documentLink.findMany({
    where: { flightId: { in: flights.map((f) => f.id) }, document: { userId } },
    select: { flightId: true, document: { select: { id: true, originalName: true } } },
    orderBy: [{ flightId: "asc" }, { documentId: "asc" }],
  });
  for (const l of links) {
    if (!l.flightId) continue;
    const doc: LegacyDocument = {
      id: l.document.id,
      name: l.document.originalName,
      url: `/api/v1/documents/${l.document.id}/file`,
    };
    out.set(l.flightId, [...(out.get(l.flightId) ?? []), doc]);
  }
  return out;
}

/**
 * Flights of the same number and route whose times the account never had to doubt (tagged
 * `UTC` on both ends): the schedule's witnesses for a legacy flight. The account's own only.
 */
export async function legacySiblings(
  userId: string,
  flights: ReadonlyArray<{
    id: string;
    flightNumber: string | null;
    depIata: string | null;
    arrIata: string | null;
  }>
): Promise<Map<string, SiblingFlight[]>> {
  const out = new Map<string, SiblingFlight[]>();
  const numbers = [...new Set(flights.flatMap((f) => (f.flightNumber ? [f.flightNumber] : [])))];
  if (numbers.length === 0) return out;
  const rows = await prisma.flight.findMany({
    where: {
      userId,
      flightNumber: { in: numbers },
      depTimeSemantics: "UTC",
      arrTimeSemantics: "UTC",
      departureTime: { not: null },
    },
    select: { flightNumber: true, depIata: true, arrIata: true, departureTime: true },
  });
  for (const f of flights) {
    const mine = rows.filter(
      (s) => s.flightNumber === f.flightNumber && s.depIata === f.depIata && s.arrIata === f.arrIata
    );
    out.set(
      f.id,
      mine.flatMap((s) =>
        s.departureTime
          ? [
              {
                day: s.departureTime.toISOString().slice(0, 10),
                depUtc: s.departureTime.toISOString().slice(11, 16),
              },
            ]
          : []
      )
    );
  }
  return out;
}
