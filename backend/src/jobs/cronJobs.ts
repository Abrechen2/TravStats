import logger from "../utils/logger";

/** One cron job: how to start it and how to stop it again. */
export interface CronJob {
  name: string;
  start: () => Promise<void> | void;
  stop: () => Promise<void> | void;
}

/**
 * The one list of schedulers. Shutdown walks this same list (`stopCronJobs`),
 * so a scheduler added here cannot be forgotten there — the hand-kept stop
 * list in `index.ts` had drifted by four.
 */
export const CRON_JOBS: CronJob[] = [
  // Hourly: finished account archives past their six hours (forgejo#433).
  {
    name: "account_archive_sweep",
    start: async () =>
      (await import("./accountArchiveSweepScheduler")).startAccountArchiveSweepScheduler(),
    stop: async () =>
      (await import("./accountArchiveSweepScheduler")).stopAccountArchiveSweepScheduler(),
  },
  // Every 5 minutes; each flight's nextApiCheckAt decides the actual timing.
  {
    name: "flight_update",
    start: async () => (await import("./flightUpdateScheduler")).startFlightUpdateScheduler(5),
    stop: async () => (await import("./flightUpdateScheduler")).stopFlightUpdateScheduler(),
  },
  {
    name: "historical_enrichment",
    start: async () =>
      (await import("./historicalEnrichmentScheduler")).startHistoricalEnrichmentScheduler(),
    stop: async () =>
      (await import("./historicalEnrichmentScheduler")).stopHistoricalEnrichmentScheduler(),
  },
  {
    name: "aeroapi_tracks",
    start: async () => (await import("./aeroapiTrackScheduler")).startAeroapiTrackScheduler(),
    stop: async () => (await import("./aeroapiTrackScheduler")).stopAeroapiTrackScheduler(),
  },
  {
    name: "airline_logo_refresh",
    start: async () =>
      (await import("./airlineLogoRefreshScheduler")).startAirlineLogoRefreshScheduler(),
    stop: async () =>
      (await import("./airlineLogoRefreshScheduler")).stopAirlineLogoRefreshScheduler(),
  },
  // Nightly: cover-less trips get a cover from the account's own photos when the scorer is sure.
  {
    name: "auto_cover",
    start: async () => (await import("./autoCoverScheduler")).startAutoCoverScheduler(),
    stop: async () => (await import("./autoCoverScheduler")).stopAutoCoverScheduler(),
  },
  // Only when CHANGE_HISTORY_RETENTION_DAYS is set; the default keeps the history.
  {
    name: "change_history_retention",
    start: async () =>
      (await import("./changeHistoryRetentionScheduler")).startChangeHistoryRetentionScheduler(),
    stop: async () =>
      (await import("./changeHistoryRetentionScheduler")).stopChangeHistoryRetentionScheduler(),
  },
  // Every 10 minutes and at start: deletions a crash interrupted (forgejo#415).
  {
    name: "account_deletion_recovery",
    start: async () =>
      (await import("./accountDeletionRecoveryScheduler")).startAccountDeletionRecoveryScheduler(),
    stop: async () =>
      (await import("./accountDeletionRecoveryScheduler")).stopAccountDeletionRecoveryScheduler(),
  },
  {
    name: "status_sweep",
    start: async () => (await import("./statusSweepScheduler")).startStatusSweepScheduler(),
    stop: async () => (await import("./statusSweepScheduler")).stopStatusSweepScheduler(),
  },
  {
    name: "elapsed_plan_sweep",
    start: async () =>
      (await import("./elapsedPlanSweepScheduler")).startElapsedPlanSweepScheduler(),
    stop: async () => (await import("./elapsedPlanSweepScheduler")).stopElapsedPlanSweepScheduler(),
  },
  // Nightly and once at start: suggestions the "already in the trip" rule now covers.
  {
    name: "suggestion_reconcile",
    start: async () =>
      (await import("./suggestionReconcileScheduler")).startSuggestionReconcileScheduler(),
    stop: async () =>
      (await import("./suggestionReconcileScheduler")).stopSuggestionReconcileScheduler(),
  },
  // Nightly: trip-less entries of the last 30 days that lie inside exactly one trip.
  {
    name: "auto_assign",
    start: async () => (await import("./autoAssignScheduler")).startAutoAssignScheduler(),
    stop: async () => (await import("./autoAssignScheduler")).stopAutoAssignScheduler(),
  },
  {
    name: "place_address_backfill",
    start: async () =>
      (await import("./placeAddressBackfillScheduler")).startPlaceAddressBackfillScheduler(),
    stop: async () =>
      (await import("./placeAddressBackfillScheduler")).stopPlaceAddressBackfillScheduler(),
  },
  // Once per boot: recordings stored before the jitter filter (forgejo#319).
  {
    name: "track_jitter_remeasure",
    start: async () =>
      (await import("./trackJitterRemeasureScheduler")).startTrackJitterRemeasureScheduler(),
    stop: async () =>
      (await import("./trackJitterRemeasureScheduler")).stopTrackJitterRemeasureScheduler(),
  },
  // Once per boot: crossings still stored as a straight line (owner, 2026-10-21).
  {
    name: "ferry_route_backfill",
    start: async () =>
      (await import("./ferryRouteBackfillScheduler")).startFerryRouteBackfillScheduler(),
    stop: async () =>
      (await import("./ferryRouteBackfillScheduler")).stopFerryRouteBackfillScheduler(),
  },
  // Once per boot: rail journeys without an operator get the inferred one.
  {
    name: "rail_operator_backfill",
    start: async () =>
      (await import("./railOperatorBackfillScheduler")).startRailOperatorBackfillScheduler(),
    stop: async () =>
      (await import("./railOperatorBackfillScheduler")).stopRailOperatorBackfillScheduler(),
  },
  // Every 10 minutes: AIS positions of ferries and cruises in progress (2026-11-22).
  {
    name: "vessel_track",
    start: async () => (await import("./vesselTrackScheduler")).startVesselTrackScheduler(),
    stop: async () => (await import("./vesselTrackScheduler")).stopVesselTrackScheduler(),
  },
  {
    name: "stay_fx_backfill",
    start: async () => (await import("./stayFxBackfillScheduler")).startStayFxBackfillScheduler(),
    stop: async () => (await import("./stayFxBackfillScheduler")).stopStayFxBackfillScheduler(),
  },
  // ADR 0004: the one-off re-cut of every account's history to the travel-local day.
  {
    name: "travel_day_recut",
    start: async () => (await import("./travelDayRecutScheduler")).startTravelDayRecutScheduler(),
    stop: async () => (await import("./travelDayRecutScheduler")).stopTravelDayRecutScheduler(),
  },
  // Spec 2026-12-11: zone completion — resume a confirmed run, open a dry run for stragglers.
  {
    name: "zone_completion",
    start: async () => (await import("./zoneCompletionScheduler")).startZoneCompletionScheduler(),
    stop: async () => (await import("./zoneCompletionScheduler")).stopZoneCompletionScheduler(),
  },
  {
    name: "data_quality_sweep",
    start: async () =>
      (await import("./dataQualitySweepScheduler")).startDataQualitySweepScheduler(),
    stop: async () => (await import("./dataQualitySweepScheduler")).stopDataQualitySweepScheduler(),
  },
  {
    name: "dawarich_country_day_sweep",
    start: async () =>
      (await import("./dawarichCountryDaySweepScheduler")).startDawarichCountryDaySweepScheduler(),
    stop: async () =>
      (await import("./dawarichCountryDaySweepScheduler")).stopDawarichCountryDaySweepScheduler(),
  },
  // Bulk re-routes paused at the provider's quota (forgejo#436), hourly.
  {
    name: "reroute_resume",
    start: async () => (await import("./rerouteResumeScheduler")).startRerouteResumeScheduler(),
    stop: async () => (await import("./rerouteResumeScheduler")).stopRerouteResumeScheduler(),
  },
  // Plugins' maintenance proposals for the inbox, every 15 min (6 h pace, sooner after new stops).
  {
    name: "plugin_maintenance_poll",
    start: async () =>
      (await import("./pluginMaintenanceScheduler")).startPluginMaintenanceScheduler(),
    stop: async () =>
      (await import("./pluginMaintenanceScheduler")).stopPluginMaintenanceScheduler(),
  },
  // Kept originals (forgejo#116), hourly at :25.
  {
    name: "document_sweep",
    start: async () => (await import("./documentSweepScheduler")).startDocumentSweepScheduler(),
    stop: async () => (await import("./documentSweepScheduler")).stopDocumentSweepScheduler(),
  },
  // Opt-in nightly Foto-Spürhund (forgejo#94), 04:55.
  {
    name: "photo_journey_scan",
    start: async () =>
      (await import("./photoJourneyScanScheduler")).startPhotoJourneyScanScheduler(),
    stop: async () => (await import("./photoJourneyScanScheduler")).stopPhotoJourneyScanScheduler(),
  },
  {
    name: "dawarich_stay_scan",
    start: async () => (await import("./dawarichStayScheduler")).startDawarichStayScheduler(),
    stop: async () => (await import("./dawarichStayScheduler")).stopDawarichStayScheduler(),
  },
  // Log retention, daily 03:45 and once now.
  {
    name: "log_retention",
    start: async () => (await import("./logRetentionScheduler")).startLogRetentionScheduler(),
    stop: async () => (await import("./logRetentionScheduler")).stopLogRetentionScheduler(),
  },
  // Sync tombstone retention (forgejo#141), daily 03:50 and once now.
  {
    name: "sync_retention",
    start: async () => (await import("./syncRetentionScheduler")).startSyncRetentionScheduler(),
    stop: async () => (await import("./syncRetentionScheduler")).stopSyncRetentionScheduler(),
  },
  // Public-URL reachability probe for the readiness check, daily 05:35 (spec 2026-11-14 §12).
  {
    name: "public_url_check",
    start: async () => (await import("./publicUrlCheckScheduler")).startPublicUrlCheckScheduler(),
    stop: async () => (await import("./publicUrlCheckScheduler")).stopPublicUrlCheckScheduler(),
  },
  // TravTrack diagnostics log retention, daily 03:40 and once now.
  {
    name: "travtrack_diagnostics_retention",
    start: async () =>
      (
        await import("./travTrackDiagnosticsRetentionScheduler")
      ).startTravTrackDiagnosticsRetentionScheduler(),
    stop: async () =>
      (
        await import("./travTrackDiagnosticsRetentionScheduler")
      ).stopTravTrackDiagnosticsRetentionScheduler(),
  },
  // Mail-intake rows, plugin calls and orphaned import results past retention, daily 03:52.
  {
    name: "privacy_retention",
    start: async () =>
      (await import("./privacyRetentionScheduler")).startPrivacyRetentionScheduler(),
    stop: async () => (await import("./privacyRetentionScheduler")).stopPrivacyRetentionScheduler(),
  },
  // TravTrack links whose flight or trip is gone, daily 03:55 (TravTrack plan T2).
  {
    name: "travtrack_orphan_links",
    start: async () =>
      (await import("./travTrackOrphanLinkScheduler")).startTravTrackOrphanLinkScheduler(),
    stop: async () =>
      (await import("./travTrackOrphanLinkScheduler")).stopTravTrackOrphanLinkScheduler(),
  },
  // Time at places: sessions and day totals of dirty days, nightly 04:40 (spec 2026-11-29).
  {
    name: "time_at_places",
    start: async () => (await import("./timeAtPlacesScheduler")).startTimeAtPlacesScheduler(),
    stop: async () => (await import("./timeAtPlacesScheduler")).stopTimeAtPlacesScheduler(),
  },
  // TravTrack country days and country questions, every 15 min (TravTrack plan E6).
  {
    name: "travtrack_projections",
    start: async () =>
      (await import("./travTrackProjectionScheduler")).startTravTrackProjectionScheduler(),
    stop: async () =>
      (await import("./travTrackProjectionScheduler")).stopTravTrackProjectionScheduler(),
  },
  // TravTrack stop and visit suggestions, nightly 03:50 in the heavy slot (catch-up).
  {
    name: "travtrack_visits_nightly",
    start: async () =>
      (await import("./travTrackVisitsNightlyScheduler")).startTravTrackVisitsNightlyScheduler(),
    stop: async () =>
      (await import("./travTrackVisitsNightlyScheduler")).stopTravTrackVisitsNightlyScheduler(),
  },
  // TravTrack trip questions, nightly 04:25 (TravTrack plan L4).
  {
    name: "travtrack_trips",
    start: async () => (await import("./travTrackTripScheduler")).startTravTrackTripScheduler(),
    stop: async () => (await import("./travTrackTripScheduler")).stopTravTrackTripScheduler(),
  },
  // Per-account WebDAV sync of the account's export, daily 05:15 (forgejo#321).
  {
    name: "webdav_sync",
    start: async () => (await import("./webdavSyncScheduler")).startWebdavSyncScheduler(),
    stop: async () => (await import("./webdavSyncScheduler")).stopWebdavSyncScheduler(),
  },
  // Trip sharing across servers: the outbox, every 30 s and when nudged (forgejo#301).
  {
    name: "trip_share_delivery",
    start: async () =>
      (await import("./tripShareDeliveryScheduler")).startTripShareDeliveryScheduler(),
    stop: async () =>
      (await import("./tripShareDeliveryScheduler")).stopTripShareDeliveryScheduler(),
  },
  // Server admission: tells an inviting server "admit me" after the admin approved it (forgejo#416).
  {
    name: "admission_delivery",
    start: async () =>
      (await import("./admissionDeliveryScheduler")).startAdmissionDeliveryScheduler(),
    stop: async () =>
      (await import("./admissionDeliveryScheduler")).stopAdmissionDeliveryScheduler(),
  },
  {
    name: "mail_intake",
    start: async () => (await import("./mailIntakeScheduler")).startMailIntakeScheduler(),
    stop: async () => (await import("./mailIntakeScheduler")).stopMailIntakeScheduler(),
  },
  {
    name: "reminder",
    start: async () => (await import("../services/reminderScheduler")).startReminderScheduler(),
    stop: async () => (await import("../services/reminderScheduler")).stopReminderScheduler(),
  },
];

/**
 * The cron jobs. Each starts on its own: one that fails to start is logged
 * and stops neither the others nor the server. Their UTC slots, and why,
 * are in each module's header (the table is in dataQualitySweepScheduler.ts).
 *
 * Started once the server listens (`index.ts`), outside tests.
 */
export async function startCronJobs(): Promise<void> {
  for (const { name, start } of CRON_JOBS) {
    try {
      await start();
      logger.info({
        operation: `server_start_${name}_scheduler`,
        message: `${name} scheduler started`,
      });
    } catch (error) {
      logger.warn({
        operation: `server_start_${name}_scheduler_error`,
        message: `Failed to start ${name} scheduler`,
        error: { message: error instanceof Error ? error.message : "Unknown error" },
      });
    }
  }
}

/** Stop every scheduler; one that fails to stop is logged and does not block the rest. */
export async function stopCronJobs(): Promise<void> {
  for (const { name, stop } of CRON_JOBS) {
    try {
      await stop();
    } catch (error) {
      logger.warn({
        operation: `server_stop_${name}_scheduler_error`,
        message: `Failed to stop ${name} scheduler`,
        error: { message: error instanceof Error ? error.message : "Unknown error" },
      });
    }
  }
}
