import type { Place, PlaceVisit, Prisma } from "../../../prisma";
import {
  PLACE_VISIT_FACT_FIELDS,
  placeFacts,
  placeVisitFacts,
  sharedPurposeKey,
  type PlaceFacts,
  type PlaceVisitFactField,
} from "../facts";
import { matchingPlaces, resolvePlace } from "./placeMatch";
import { joinLabel, plainData, type EntityAdapter, type SharedRow } from "./types";

/**
 * A place visit (owner, 2026-11-29). The place is a row of each account's own: it travels as the
 * pseudo-fact `place` and is matched on the receiving side (`placeMatch.ts`), so a visit never
 * renames a place the receiver already has. Companions, rating and photos stay with the visitor.
 */

type VisitWithPlace = PlaceVisit & { place: Place; businessHold?: { id: string } | null };
const INCLUDE = { place: true, businessHold: { select: { id: true } } } as const;

function visitRow(row: VisitWithPlace): SharedRow {
  return {
    id: row.id,
    userId: row.userId,
    tripId: row.tripId,
    shareKey: row.shareKey,
    facts: {
      ...placeVisitFacts(row),
      place: placeFacts(row.place),
    },
    label: joinLabel(row.place.name),
    zones: { visitedAtUtc: row.visitedZone },
    withheld: !!row.businessHold,
  };
}

const placeOf = (facts: Record<string, unknown>): PlaceFacts => facts.place as PlaceFacts;

/** The UTC calendar day a visit is on, or null when undated. */
function dayOf(facts: Pick<PlaceVisit, "visitedAt" | "visitedAtUtc">): string | null {
  const at = facts.visitedAtUtc ?? facts.visitedAt;
  return at ? new Date(at).toISOString().slice(0, 10) : null;
}

export const placeVisitAdapter: EntityAdapter = {
  entity: "placeVisit",
  fields: [...PLACE_VISIT_FACT_FIELDS, "place"],
  async load(c, ids) {
    const rows = await c.placeVisit.findMany({ where: { id: { in: [...ids] } }, include: INCLUDE });
    return rows.map(visitRow);
  },
  async copiesOf(c, shareKey, groupId) {
    const rows = await c.placeVisit.findMany({
      where: { shareKey, trip: { shareGroupId: groupId } },
      include: INCLUDE,
    });
    return rows.map(visitRow);
  },
  async setKey(c, id, key) {
    await c.placeVisit.update({ where: { id }, data: { shareKey: key } });
  },
  async createCopy(c, source, recipientId, recipientTripId) {
    const facts = source.facts as Pick<PlaceVisit, PlaceVisitFactField>;
    const copy = await c.placeVisit.create({
      data: {
        ...placeVisitFacts(facts),
        placeId: await resolvePlace(c, recipientId, placeOf(source.facts)),
        userId: recipientId,
        tripId: recipientTripId,
        shareKey: source.shareKey,
      },
      select: { id: true },
    });
    return copy.id;
  },
  async apply(c, copy, values, keys) {
    const data = plainData(
      values,
      keys,
      PLACE_VISIT_FACT_FIELDS
    ) as Prisma.PlaceVisitUncheckedUpdateInput;
    if (keys.includes("purposeKey"))
      data.purposeKey = sharedPurposeKey((values.purposeKey as string | null) ?? null);
    // A different place: this account's own match for it (or a new place) — never a rename.
    if (keys.includes("place") && values.place)
      data.placeId = await resolvePlace(c, copy.userId, placeOf(values));
    if (Object.keys(data).length > 0) await c.placeVisit.update({ where: { id: copy.id }, data });
  },
  async remove(c, id) {
    await c.placeVisit.delete({ where: { id } });
  },
  async ownMatches(c, source, recipientId) {
    const places = await matchingPlaces(c, recipientId, placeOf(source.facts));
    if (places.length === 0) return [];
    const day = dayOf(source.facts as Pick<PlaceVisit, "visitedAt" | "visitedAtUtc">);
    const visits = await c.placeVisit.findMany({
      where: { userId: recipientId, shareKey: null, placeId: { in: places } },
      select: { id: true, tripId: true, visitedAt: true, visitedAtUtc: true, placeId: true },
      orderBy: { createdAt: "asc" },
    });
    return visits
      .filter((v) => dayOf(v) === day)
      .sort((a, b) => places.indexOf(a.placeId) - places.indexOf(b.placeId))
      .map((v) => ({ id: v.id, tripId: v.tripId }));
  },
};
