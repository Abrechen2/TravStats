import { prisma } from "../../../db";
import { rankCandidates, tripView, type LinkTripView } from "../linkPreview";
import { AppError } from "../../../middleware/errorHandler";
import logger from "../../../utils/logger";

/**
 * Accepting an offer creates a NEW trip. When the receiver already holds the same trip (the
 * 2026-11-28 incident: 20 of 23 accepted offers were trips the person had), that is a duplicate,
 * so the accept is refused with the likely copies and a hint to link instead. The match is the
 * link flow's own (`rankCandidates` over the caller's unshared trips), so what the guard calls a
 * copy is what "link" would offer. `createNew` is the person's answer after seeing the hint.
 */
export async function refuseWhenLikelyCopy(
  userId: string,
  origin: string,
  offered: { id: string; trip: Record<string, unknown> }
): Promise<void> {
  const text = (v: unknown) => (typeof v === "string" && v !== "" ? v : null);
  const view: LinkTripView = {
    id: offered.id,
    name: text(offered.trip.name) ?? "",
    startDay: text(offered.trip.startDay),
    endDay: text(offered.trip.endDay),
  };
  const trips = await prisma.trip.findMany({
    where: { userId, shareGroupId: null },
    select: { id: true, name: true, startDay: true, endDay: true },
  });
  const candidates = rankCandidates(view, trips.map(tripView));
  if (candidates.length === 0) return;
  logger.info(
    { operation: "share_remote_refused", code: "SHARE_OFFER_HAS_LIKELY_COPY", userId, origin },
    "Offer matches a trip the caller holds"
  );
  throw new AppError(
    "You probably already have this trip; link it instead, or accept it as a new trip with createNew",
    409,
    "SHARE_OFFER_HAS_LIKELY_COPY",
    undefined,
    {
      hint: "link",
      candidates: candidates.map((c) => ({
        id: c.id,
        title: c.name,
        startDay: c.startDay,
        endDay: c.endDay,
        reason: c.reason,
      })),
    }
  );
}
