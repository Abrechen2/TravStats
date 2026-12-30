/**
 * Pending Update Service
 *
 * Manages pending flight updates, including applying, rejecting, and editing them.
 * Also calculates statistics impact of updates.
 */

import { propagateWrite, shareSnapshot, SHARE_TX_TIMEOUT_MS } from "./sharing/propagate";
import { PrismaClient, PendingFlightUpdate, Flight, Prisma } from "../prisma";
import { prisma } from "../db";
import logger from "../utils/logger";
import { getCachedAirports } from "./airportCache";
import { TzUnresolvedError } from "../shared/time/errors";
import { zoneOf } from "../shared/time/zoneOf";
import { normalizeRegistration } from "../shared/aircraftRegistration";
import { atcCallsign } from "./flightLookup/liveIdentity";
import { isDeviceSource } from "./flightDevice/deviceSource";
import {
  calculateStatisticsImpact,
  type StatisticsImpact,
} from "./pendingUpdates/statisticsImpact";
import {
  calculateChanges,
  proposalWithEdits,
  restrictToUncontestedProposal,
  type ChangeEntry,
  type FlightDataSnapshot,
} from "./pendingUpdates/snapshot";

export type { ChangeEntry, FlightDataSnapshot } from "./pendingUpdates/snapshot";

const prismaClient = prisma as PrismaClient;

/**
 * API sources whose data comes from a live provider: their times are true
 * UTC and applying them counts as live tracking. Kept in sync with
 * `FlightLookupSource` in flightLookup.ts.
 */
const LIVE_API_SOURCES = ["aeroapi", "aviationstack", "airlabs", "aerodatabox", "opensky"];

/** Metadata for pending updates (e.g. historical enrichment) */
interface PendingUpdateMetadata {
  isHistoricalEnrichment?: boolean;
  confidence?: number;
  sourceFlightsCount?: number;
  [key: string]: unknown;
}

/** Enrichment history entry stored on Flight */
interface EnrichmentHistoryEntry {
  type: string;
  timestamp: string;
  confidence?: number;
  source?: string;
  sourceFlightsCount?: number;
}

/**
 * Get all pending updates for a user
 */
export async function getPendingUpdates(
  userId: string,
  filters?: {
    status?: string;
    flightId?: string;
  }
): Promise<PendingFlightUpdate[]> {
  const where: Prisma.PendingFlightUpdateWhereInput = {
    userId,
  };

  if (filters?.status) {
    where.status = filters.status;
  }

  if (filters?.flightId) {
    where.flightId = filters.flightId;
  }

  return await prismaClient.pendingFlightUpdate.findMany({
    where,
    include: {
      flight: {
        select: {
          id: true,
          flightNumber: true,
          airline: true,
          departureTime: true,
          arrivalTime: true,
          depIata: true,
          arrIata: true,
        },
      },
    },
    orderBy: {
      createdAt: "desc",
    },
  });
}

/**
 * Get a single pending update by ID
 */
export async function getPendingUpdateById(
  id: string,
  userId: string
): Promise<(PendingFlightUpdate & { flight: Flight | null }) | null> {
  return (await prismaClient.pendingFlightUpdate.findFirst({
    where: {
      id,
      userId,
    },
    include: {
      flight: true,
    },
  })) as (PendingFlightUpdate & { flight: Flight | null }) | null;
}

/**
 * Update a pending update with edited data
 */
export async function updatePendingUpdate(
  id: string,
  userId: string,
  editedData: FlightDataSnapshot
): Promise<PendingFlightUpdate | null> {
  try {
    const pendingUpdate = await getPendingUpdateById(id, userId);
    if (!pendingUpdate) {
      throw new Error("Pending update not found");
    }

    // `edited` too, not just `pending`. The card offers "edit" for an already
    // edited suggestion — correctly, since nothing has been applied yet — and
    // the server refused it, so the button was there and did not work
    // (AUD-094). These are the same two statuses `applyPendingUpdate` accepts.
    if (pendingUpdate.status !== "pending" && pendingUpdate.status !== "edited") {
      throw new Error("Can only edit pending or edited updates");
    }

    // The edit lands ON the proposal. Replacing the proposal with it dropped
    // every field the editor did not send — actual times, a cancellation, a
    // route — so editing a gate cost the flight what the provider had reported.
    // A second edit builds on the first rather than on the bare proposal.
    const mergedData = proposalWithEdits(
      proposalWithEdits(
        pendingUpdate.proposedData as FlightDataSnapshot | null,
        pendingUpdate.editedData as FlightDataSnapshot | null
      ),
      editedData
    );
    const editedChanges = calculateChanges(
      pendingUpdate.originalData as FlightDataSnapshot,
      mergedData
    );

    // Recalculate statistics impact
    if (!pendingUpdate.flight) {
      throw new Error("Flight not found for pending update");
    }
    const statisticsImpact = await previewStatisticsImpact(id, userId, mergedData);

    const updated = await prismaClient.pendingFlightUpdate.update({
      where: { id },
      data: {
        editedData: mergedData as unknown as Prisma.InputJsonValue,
        editedChanges: editedChanges as unknown as Prisma.InputJsonValue,
        statisticsImpact: statisticsImpact as unknown as Prisma.InputJsonValue,
        editedAt: new Date(),
        status: "edited",
        updatedAt: new Date(),
      },
    });

    logger.info({
      operation: "update_pending_update",
      message: "Updated pending flight update",
      context: {
        pendingUpdateId: id,
        userId,
      },
    });

    return updated;
  } catch (error) {
    logger.error({
      operation: "update_pending_update_error",
      message: "Failed to update pending update",
      context: { id, userId },
      error: {
        message: error instanceof Error ? error.message : "Unknown error",
        stack: error instanceof Error ? error.stack : undefined,
      },
    });
    return null;
  }
}

/**
 * Apply a pending update to the flight
 */
export async function applyPendingUpdate(id: string, userId: string): Promise<Flight | null> {
  try {
    const pendingUpdate = await getPendingUpdateById(id, userId);
    if (!pendingUpdate || !pendingUpdate.flight) {
      throw new Error("Pending update not found");
    }

    if (pendingUpdate.status !== "pending" && pendingUpdate.status !== "edited") {
      throw new Error("Can only apply pending or edited updates");
    }

    if (!pendingUpdate.flight) {
      throw new Error("Flight not found for pending update");
    }

    const flight = pendingUpdate.flight;
    // Merged rather than `editedData || proposedData`: rows edited before the
    // edit was stored merged carry only the fields the old schema let through.
    const dataToApply =
      pendingUpdate.editedData || pendingUpdate.proposedData
        ? proposalWithEdits(
            pendingUpdate.proposedData as FlightDataSnapshot | null,
            pendingUpdate.editedData as FlightDataSnapshot | null
          )
        : null;

    if (!dataToApply) {
      throw new Error("No data to apply");
    }

    // Get airport coordinates if airports changed
    let depLat = flight.depLat;
    let depLon = flight.depLon;
    let arrLat = flight.arrLat;
    let arrLon = flight.arrLon;
    // The zone follows the airport (ADR 0002 D2): set when the airport changes,
    // otherwise derived below where a row still lacks one.
    let depZone: string | null | undefined;
    let arrZone: string | null | undefined;

    if (dataToApply.depIata || dataToApply.depIcao) {
      const airportCodes = new Set<string>();
      if (dataToApply.depIata) airportCodes.add(String(dataToApply.depIata));
      if (dataToApply.depIcao) airportCodes.add(String(dataToApply.depIcao));
      if (dataToApply.arrIata) airportCodes.add(String(dataToApply.arrIata));
      if (dataToApply.arrIcao) airportCodes.add(String(dataToApply.arrIcao));

      const airports = await getCachedAirports(Array.from(airportCodes));
      const depAirport = airports.get(String(dataToApply.depIata || dataToApply.depIcao || ""));
      const arrAirport = airports.get(String(dataToApply.arrIata || dataToApply.arrIcao || ""));

      if (depAirport) {
        depLat = depAirport.lat;
        depLon = depAirport.lon;
        depZone = zoneOf({ catalogueZone: depAirport.timezone, lat: depLat, lon: depLon });
      }
      if (arrAirport) {
        arrLat = arrAirport.lat;
        arrLon = arrAirport.lon;
        arrZone = zoneOf({ catalogueZone: arrAirport.timezone, lat: arrLat, lon: arrLon });
      }
    }

    // Check if this is a historical enrichment
    const metadata = pendingUpdate.metadata as PendingUpdateMetadata | null;
    const isHistoricalEnrichment = metadata?.isHistoricalEnrichment === true;

    // Prepare update data
    const nextActualDeparture = dataToApply.actualDeparture
      ? new Date(String(dataToApply.actualDeparture))
      : flight.actualDeparture;
    const nextActualArrival = dataToApply.actualArrival
      ? new Date(String(dataToApply.actualArrival))
      : flight.actualArrival;

    const nextDepartureTime = dataToApply.departureTime
      ? new Date(String(dataToApply.departureTime))
      : flight.departureTime;
    const nextArrivalTime = dataToApply.arrivalTime
      ? new Date(String(dataToApply.arrivalTime))
      : flight.arrivalTime;

    const updateData: Prisma.FlightUpdateInput = {
      airline: dataToApply.airline ?? flight.airline,
      aircraft: dataToApply.aircraft ?? flight.aircraft,
      gate: dataToApply.gate ?? flight.gate,
      terminal: dataToApply.terminal ?? flight.terminal,
      depIata: dataToApply.depIata ?? flight.depIata,
      depIcao: dataToApply.depIcao ?? flight.depIcao,
      depName: dataToApply.depName ?? flight.depName,
      depLat,
      depLon,
      arrIata: dataToApply.arrIata ?? flight.arrIata,
      arrIcao: dataToApply.arrIcao ?? flight.arrIcao,
      arrName: dataToApply.arrName ?? flight.arrName,
      arrLat,
      arrLon,
      departureTime: nextDepartureTime,
      arrivalTime: nextArrivalTime,
      actualDeparture: nextActualDeparture,
      actualArrival: nextActualArrival,
      // Keep delayMinutes in sync with actual vs. scheduled departure so the
      // UI shows the correct delay without a manual edit.
      delayMinutes:
        nextActualDeparture && nextDepartureTime
          ? Math.round((nextActualDeparture.getTime() - nextDepartureTime.getTime()) / 60000)
          : flight.delayMinutes,
      // Don't change status automatically — with one exception: a
      // cancellation the provider reported (TravStats#156).
      ...(dataToApply.status === "cancelled" ? { status: "cancelled" } : {}),
    };

    const registration = normalizeRegistration(dataToApply.aircraftRegistration);
    const callsign = atcCallsign(dataToApply.callsign);
    if (!flight.aircraftRegistration?.trim() && registration)
      updateData.aircraftRegistration = registration;
    if (!flight.callsign?.trim() && callsign) updateData.callsign = callsign;

    // Update route data if present
    if (dataToApply.actualRoute !== undefined) {
      updateData.actualRoute = dataToApply.actualRoute as Prisma.InputJsonValue;
    }
    if (dataToApply.overflownCountries !== undefined) {
      updateData.overflownCountries = dataToApply.overflownCountries ?? undefined;
    }
    if (dataToApply.routeDistance !== undefined) {
      updateData.routeDistance = dataToApply.routeDistance;
    }
    if (isHistoricalEnrichment) {
      updateData.routeSource = "historical_aggregation";
    } else if (LIVE_API_SOURCES.includes(pendingUpdate.apiSource)) {
      updateData.routeSource = "live_tracking";
      updateData.hasLiveTracking = true;
      // Live APIs report true UTC. When the stored row still carries legacy
      // semantics (LEGACY_FAKE_UTC / DATE_ONLY / UNKNOWN), applying a real-UTC
      // value without upgrading the flag would make the display layer
      // re-interpret the corrected timestamp via the airport timezone —
      // shifting every shown time by the airport's UTC offset.
      if (dataToApply.departureTime && flight.depTimeSemantics !== "UTC") {
        updateData.depTimeSemantics = "UTC";
        depZone ??= flight.depTimezone ?? zoneOf({ lat: depLat, lon: depLon });
        if (!depZone) throw new TzUnresolvedError("the departure airport has no zone");
      }
      if (dataToApply.arrivalTime && flight.arrTimeSemantics !== "UTC") {
        updateData.arrTimeSemantics = "UTC";
        arrZone ??= flight.arrTimezone ?? zoneOf({ lat: arrLat, lon: arrLon });
        if (!arrZone) throw new TzUnresolvedError("the arrival airport has no zone");
      }
    }
    // Never leave a zone behind that belongs to the old airport or is missing
    // next to an instant: the flip above and an airport change both write it.
    if (depZone && depZone !== flight.depTimezone) updateData.depTimezone = depZone;
    if (arrZone && arrZone !== flight.arrTimezone) updateData.arrTimezone = arrZone;

    // Set data source and last modified by
    if (isHistoricalEnrichment) {
      // Preserve original data source if it exists, otherwise set to historical_enrichment
      if (!flight.dataSource) {
        updateData.dataSource = "historical_enrichment";
      }
      updateData.lastModifiedBy = "historical_enrichment";
    } else if (isDeviceSource(pendingUpdate.apiSource)) {
      // A phone's observation (forgejo#194) speaks for the times, not for
      // where the row came from, so `dataSource` keeps saying that.
      updateData.lastModifiedBy = pendingUpdate.apiSource;
    } else {
      // For live updates
      if (pendingUpdate.apiSource && pendingUpdate.apiSource !== "historical_aggregation") {
        updateData.dataSource = "live_update";
        updateData.lastModifiedBy = "auto_update";
      }
    }

    // Update enrichment history
    if (isHistoricalEnrichment && metadata) {
      const existingHistory = (Array.isArray(flight.enrichmentHistory)
        ? flight.enrichmentHistory
        : []) as unknown as EnrichmentHistoryEntry[];
      const newHistoryEntry: EnrichmentHistoryEntry = {
        type: "historical_enrichment",
        timestamp: new Date().toISOString(),
        confidence: metadata.confidence,
        source: "aggregated_from_live_flights",
        sourceFlightsCount: metadata.sourceFlightsCount,
      };
      updateData.enrichmentHistory = [
        ...existingHistory,
        newHistoryEntry,
      ] as unknown as Prisma.InputJsonValue;
    }

    // Only what was actually PROPOSED, and only where the user has not moved on.
    //
    // `updateData` above describes the whole desired flight, so applying it
    // wrote back snapshot values for fields the proposal never suggested
    // changing — silently reverting anything the user had corrected by hand
    // since the suggestion was made, with nothing on screen to say so
    // (AUD-092). Both halves are answerable from the row itself: `changes`
    // names the proposed fields, and `originalData` is the flight as it stood
    // when the snapshot was taken.
    const skipped = restrictToUncontestedProposal(
      updateData,
      (pendingUpdate.editedChanges ?? pendingUpdate.changes) as unknown as ChangeEntry[] | null,
      pendingUpdate.originalData as FlightDataSnapshot | null,
      flight
    );
    if (skipped.length > 0) {
      logger.info({
        operation: "apply_pending_update_skipped_fields",
        message: "Left fields alone that the user changed after the suggestion was made",
        context: { pendingUpdateId: id, flightId: flight.id, skipped },
      });
    }

    // The flight this would PRODUCE has to be a possible flight. An edited
    // suggestion goes onto the row without passing the invariants the ordinary
    // flight write path enforces, so an arrival before its departure could be
    // stored through this door and through no other (AUD-093). Checked after
    // the field filter above, on exactly the values about to be written.
    const resultingDeparture =
      (updateData.departureTime as Date | null | undefined) ?? flight.departureTime;
    const resultingArrival =
      (updateData.arrivalTime as Date | null | undefined) ?? flight.arrivalTime;
    if (
      resultingDeparture &&
      resultingArrival &&
      resultingArrival.getTime() < resultingDeparture.getTime()
    ) {
      throw new Error("Arrival time must not precede departure time");
    }

    // An accepted suggestion is the member's own change: on a shared trip it
    // reaches the other copies (design 2026-10-09) — in one transaction, so
    // neither the flight nor the suggestion's status moves if the copies cannot.
    const updatedFlight = await prisma.$transaction(
      async (tx) => {
        const before = await shareSnapshot(tx, "flight", flight.id);
        // An edit between reading the proposal and writing it must still win.
        const written = await tx.flight.update({
          where: {
            id: flight.id,
            ...(updateData.aircraftRegistration && {
              aircraftRegistration: flight.aircraftRegistration,
            }),
            ...(updateData.callsign && { callsign: flight.callsign }),
          },
          data: updateData,
        });
        await propagateWrite(tx, userId, "flight", flight.id, before);
        await tx.pendingFlightUpdate.update({
          where: { id },
          data: {
            status: "applied",
            appliedAt: new Date(),
            updatedAt: new Date(),
          },
        });
        return written;
      },
      { timeout: SHARE_TX_TIMEOUT_MS }
    );

    // Update user statistics
    await updateUserStatistics(userId, "applied");

    logger.info({
      operation: "apply_pending_update",
      message: "Applied pending flight update",
      context: {
        pendingUpdateId: id,
        flightId: flight.id,
        userId,
      },
    });

    return updatedFlight;
  } catch (error) {
    logger.error({
      operation: "apply_pending_update_error",
      message: "Failed to apply pending update",
      context: { id, userId },
      error: {
        message: error instanceof Error ? error.message : "Unknown error",
        stack: error instanceof Error ? error.stack : undefined,
      },
    });
    return null;
  }
}

/**
 * Reject a pending update
 */
export async function rejectPendingUpdate(id: string, userId: string): Promise<boolean> {
  try {
    const pendingUpdate = await getPendingUpdateById(id, userId);
    if (!pendingUpdate) {
      throw new Error("Pending update not found");
    }

    if (pendingUpdate.status !== "pending" && pendingUpdate.status !== "edited") {
      throw new Error("Can only reject pending or edited updates");
    }

    await prismaClient.pendingFlightUpdate.update({
      where: { id },
      data: {
        status: "rejected",
        rejectedAt: new Date(),
        updatedAt: new Date(),
      },
    });

    // Update user statistics
    await updateUserStatistics(userId, "rejected");

    logger.info({
      operation: "reject_pending_update",
      message: "Rejected pending flight update",
      context: {
        pendingUpdateId: id,
        userId,
      },
    });

    return true;
  } catch (error) {
    logger.error({
      operation: "reject_pending_update_error",
      message: "Failed to reject pending update",
      context: { id, userId },
      error: {
        message: error instanceof Error ? error.message : "Unknown error",
        stack: error instanceof Error ? error.stack : undefined,
      },
    });
    return false;
  }
}

/**
 * Update user statistics for pending updates
 */
export async function updateUserStatistics(
  userId: string,
  action: "applied" | "rejected" | "edited" | "expired"
): Promise<void> {
  try {
    const stats = await prismaClient.pendingUpdateStatistics.findUnique({
      where: { userId },
    });

    const updateData: Prisma.PendingUpdateStatisticsUpdateInput = {
      lastUpdated: new Date(),
    };

    if (action === "applied") {
      updateData.appliedUpdates = { increment: 1 };
    } else if (action === "rejected") {
      updateData.rejectedUpdates = { increment: 1 };
    } else if (action === "edited") {
      updateData.editedUpdates = { increment: 1 };
    } else if (action === "expired") {
      updateData.expiredUpdates = { increment: 1 };
    }

    updateData.totalUpdates = { increment: 1 };

    if (stats) {
      await prismaClient.pendingUpdateStatistics.update({
        where: { userId },
        data: updateData,
      });
    } else {
      await prismaClient.pendingUpdateStatistics.create({
        data: {
          userId,
          totalUpdates: 1,
          appliedUpdates: action === "applied" ? 1 : 0,
          rejectedUpdates: action === "rejected" ? 1 : 0,
          editedUpdates: action === "edited" ? 1 : 0,
          expiredUpdates: action === "expired" ? 1 : 0,
          mostChangedFields: {},
          lastUpdated: new Date(),
        },
      });
    }
  } catch (error) {
    logger.error({
      operation: "update_user_statistics_error",
      message: "Failed to update user statistics",
      context: { userId, action },
      error: {
        message: error instanceof Error ? error.message : "Unknown error",
      },
    });
  }
}

/**
 * Cleanup expired pending updates
 */
export async function cleanupExpiredUpdates(): Promise<number> {
  try {
    const now = new Date();

    // Get expired updates (only need userId for statistics)
    const expired = await prismaClient.pendingFlightUpdate.findMany({
      where: {
        status: "pending",
        expiresAt: { lt: now },
      },
      select: { id: true, userId: true },
    });

    if (expired.length > 0) {
      // Batch update all expired statuses at once (instead of N individual updates)
      await prismaClient.pendingFlightUpdate.updateMany({
        where: {
          id: { in: expired.map((u) => u.id) },
        },
        data: {
          status: "expired",
          updatedAt: new Date(),
        },
      });

      // Update user statistics (grouped by userId to minimize DB calls)
      const userIds = [...new Set(expired.map((u) => u.userId))];
      for (const userId of userIds) {
        const count = expired.filter((u) => u.userId === userId).length;
        for (let i = 0; i < count; i++) {
          await updateUserStatistics(userId, "expired");
        }
      }
    }

    logger.info({
      operation: "cleanup_expired_updates",
      message: "Cleaned up expired pending updates",
      context: {
        count: expired.length,
      },
    });

    return expired.length;
  } catch (error) {
    logger.error({
      operation: "cleanup_expired_updates_error",
      message: "Failed to cleanup expired updates",
      error: {
        message: error instanceof Error ? error.message : "Unknown error",
      },
    });
    return 0;
  }
}

/**
 * Preview statistics impact without saving
 */
export async function previewStatisticsImpact(
  pendingUpdateId: string,
  userId: string,
  editedData?: FlightDataSnapshot
): Promise<StatisticsImpact | null> {
  const pendingUpdate = await getPendingUpdateById(pendingUpdateId, userId);
  if (!pendingUpdate || !pendingUpdate.flight) {
    return null;
  }

  const flight = pendingUpdate.flight;
  const dataToUse =
    editedData || pendingUpdate.proposedData
      ? proposalWithEdits(
          pendingUpdate.proposedData as FlightDataSnapshot | null,
          editedData ?? null
        )
      : null;

  if (!dataToUse) {
    return null;
  }

  // Get airport coordinates if needed
  const airportCodes = new Set<string>();
  if (dataToUse.depIata) airportCodes.add(String(dataToUse.depIata));
  if (dataToUse.depIcao) airportCodes.add(String(dataToUse.depIcao));
  if (dataToUse.arrIata) airportCodes.add(String(dataToUse.arrIata));
  if (dataToUse.arrIcao) airportCodes.add(String(dataToUse.arrIcao));

  const airports = await getCachedAirports(Array.from(airportCodes));

  // Build flight data with coordinates
  const flightData = {
    ...dataToUse,
    depLat:
      airports.get(String(dataToUse.depIata || dataToUse.depIcao || ""))?.lat || flight.depLat,
    depLon:
      airports.get(String(dataToUse.depIata || dataToUse.depIcao || ""))?.lon || flight.depLon,
    arrLat:
      airports.get(String(dataToUse.arrIata || dataToUse.arrIcao || ""))?.lat || flight.arrLat,
    arrLon:
      airports.get(String(dataToUse.arrIata || dataToUse.arrIcao || ""))?.lon || flight.arrLon,
  };

  return await calculateStatisticsImpact(
    flight,
    pendingUpdate.originalData as FlightDataSnapshot,
    flightData
  );
}

// The arithmetic lives in `pendingUpdates/statisticsImpact` — see its header
// for the seam. Re-exported so every existing importer of this module is
// untouched.
export {
  calculateStatisticsImpact,
  type StatisticsImpact,
} from "./pendingUpdates/statisticsImpact";
