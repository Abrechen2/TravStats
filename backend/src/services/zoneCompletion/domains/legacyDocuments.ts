import { prisma } from "../../../db";
import type { LegacyDocument } from "./legacyFlights";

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
