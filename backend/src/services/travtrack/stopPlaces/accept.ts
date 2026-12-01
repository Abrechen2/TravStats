import { prisma } from "../../../db";
import { overlapShare } from "../../locationEvidence/journeys/entryWindows";
import type { LegSpan } from "../legs/setMode";
import type { Stop } from "../legs/types";
import { resolveStays, stopNotFound } from "./resolve";
import { applyOwnerName } from "./ownerName";
import { recordAcceptedVisit, reaskPlugins, removeAcceptedVisit } from "./acceptVisit";

/**
 * `PUT /travtrack/stops/place` (spec "As built — stop places"): store the name
 * the owner accepted for a stop, or remove it with `null`, and answer the
 * recomputed stop. Bound to the span sent, not to a point or a derived stop,
 * so it survives a late point; a span under no stop is
 * `TRAVTRACK_STOP_NOT_FOUND` and stores nothing. The span sent is a part of a stay
 * as the day view shows it; the name is stored on the WHOLE stay (`resolve.ts`), so
 * both days of a night show it, and it is read against the unclipped stay. Removing first drops every
 * stored name that covers a stop under the span, then says so if no stop is
 * there (the points may no longer make one).
 */

export type AcceptedPlace = { name: string; lat?: number | null; lon?: number | null };

/** Every stored name that covers a stop under the span. */
async function dropStoredNames(userId: string, span: LegSpan, stay: Stop | null): Promise<void> {
  const stored = await prisma.travTrackStopPlace.findMany({
    where: {
      userId,
      fromMs: { lt: BigInt(Math.max(span.untilMs, stay?.untilMs ?? 0)) },
      untilMs: { gt: BigInt(Math.min(span.fromMs, stay?.fromMs ?? span.fromMs)) },
    },
    select: { id: true, fromMs: true, untilMs: true },
  });
  const drop = stored
    .filter(
      (r) =>
        (Number(r.fromMs) === span.fromMs && Number(r.untilMs) === span.untilMs) ||
        (stay !== null &&
          // Either way round: the day view also names a stop that outgrew its stored span.
          (overlapShare(stay, { fromMs: Number(r.fromMs), untilMs: Number(r.untilMs) }) > 0.5 ||
            overlapShare({ fromMs: Number(r.fromMs), untilMs: Number(r.untilMs) }, stay) > 0.5))
    )
    .map((r) => r.id);
  await prisma.travTrackStopPlace.deleteMany({ where: { userId, id: { in: drop } } });
}

export async function setStopPlace(
  userId: string,
  span: LegSpan,
  place: AcceptedPlace | null
): Promise<Stop> {
  const { stay } = await resolveStays(userId, span);
  if (place === null) {
    await dropStoredNames(userId, span, stay);
    if (stay !== null) await removeAcceptedVisit(userId, stay);
  } else {
    if (stay === null) throw stopNotFound();
    // The place visit is the record (`acceptVisit.ts`); a name stored for the stop earlier
    // (accepted before the visit was written) is dropped, so there is one source of truth.
    const named = { name: place.name, lat: place.lat ?? null, lon: place.lon ?? null };
    const made = await recordAcceptedVisit(userId, stay, named);
    await dropStoredNames(userId, span, stay);
    // The owner's name wins over every guess an open finding of the stop still offers.
    await applyOwnerName(userId, stay, place.name);
    await reaskPlugins(userId, stay, named, made.visitId);
  }
  const { part } = await resolveStays(userId, span);
  if (part === null) throw stopNotFound();
  return part;
}
