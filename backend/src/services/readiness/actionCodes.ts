import type { CheckId, NoteId } from "../../shared/readinessCatalogue";

/**
 * Stable codes for what a readiness item's button does, beside the web's
 * settings path (`action`). A client that is not the web (the Companion) has no
 * settings tree to resolve a path against; it maps these to its own screens and,
 * for a code it does not know, shows the item without a button. Codes are never
 * renamed or reused — a new destination gets a new code.
 *
 * `reviewEntries`: the fix is per entry (`GET /readiness/items/{id}/entries`).
 */
export const READINESS_ACTION_CODES = [
  "openMailSettings",
  "openAddressSettings",
  "openBackupSettings",
  "openWebdavService",
  "openServices",
  "openMailIntakeService",
  "openTravelKinds",
  "openHome",
  "openPhones",
  "openTravtrackRecording",
  "openApiKeys",
  "openDataImport",
  "openReminders",
  "openOwnServers",
  "openRoutingService",
  "openRoutingKey",
  "openSecurity",
  "openMaintenance",
  "openTravtrackDetection",
  "openTravtrackQuality",
  "reviewEntries",
  "openTripSuggestions",
  "openCalendarSources",
  "openSources",
] as const;
export type ReadinessActionCode = (typeof READINESS_ACTION_CODES)[number];

/** Exhaustive: a check added to the catalogue without a code is a type error. */
export const CHECK_ACTION_CODES: Readonly<Record<CheckId, ReadinessActionCode>> = {
  "admin.smtp": "openMailSettings",
  "admin.publicUrl": "openAddressSettings",
  "admin.backup": "openBackupSettings",
  "admin.disk": "openBackupSettings",
  "admin.offsite": "openWebdavService",
  "admin.recoveryKey": "openBackupSettings",
  "admin.keySwapInterrupted": "openBackupSettings",
  "admin.providerKeys": "openServices",
  "admin.bookingMailbox": "openMailIntakeService",
  "user.domains": "openTravelKinds",
  "user.home": "openHome",
  "user.phonePaired": "openPhones",
  "user.firstPosition": "openTravtrackRecording",
  "user.apiKeys": "openApiKeys",
  "user.mailForwarding": "openDataImport",
  "user.notificationEmail": "openReminders",
  "admin.railRouter": "openOwnServers",
  "admin.railReroute": "openOwnServers",
  "admin.railRerouteMissed": "openOwnServers",
  "admin.roadRouting": "openRoutingService",
  "admin.routingKeyUnused": "openRoutingService",
  "admin.routingProviderDown": "openRoutingService",
  "admin.routingProviderEmpty": "openRoutingService",
  "admin.twoFactor": "openSecurity",
  "admin.demoAccount": "openMaintenance",
  "user.railStraight": "openOwnServers",
  "user.roadStraight": "openRoutingKey",
  "user.travtrackSilent": "openPhones",
  "user.visitScanBacklog": "openTravtrackDetection",
  "user.travtrackDerivation": "openTravtrackRecording",
  "user.travtrackQuestionableDays": "openTravtrackQuality",
  "user.flightsNoTimes": "reviewEntries",
  "user.staysNoCoords": "reviewEntries",
  "user.duplicateVisits": "reviewEntries",
  "user.companionDuplicates": "reviewEntries",
  "user.tripCountryMismatch": "reviewEntries",
  "user.packageDoublePriced": "reviewEntries",
  "user.flightsLegacyTime": "reviewEntries",
  "user.flightsMidnightPlaceholder": "reviewEntries",
  "user.flightsNoArrival": "reviewEntries",
  "user.flightsDateOnly": "reviewEntries",
  "user.zoneMismatch": "reviewEntries",
  "user.mailAutoAttach": "openDataImport",
  "user.tripPurposes": "openTripSuggestions",
  "user.calendarNoRule": "openCalendarSources",
  "user.sourcesFailing": "openSources",
};

/** Why an update note offers no button — the stable form of the catalogue's `noActionReason` prose. */
export const NO_ACTION_CODES = [
  "behaviourFixed",
  "mergedAutomatically",
  "recutAutomatically",
] as const;
export type NoActionCode = (typeof NO_ACTION_CODES)[number];

/** Exhaustive over the notes that have no action; a note with one is absent. */
export const NOTE_NO_ACTION_CODES: Readonly<Partial<Record<NoteId, NoActionCode>>> = {
  "2.8.0.settingsRemoved": "behaviourFixed",
  "2.8.0.friendsMerged": "mergedAutomatically",
  "2.9.0.travelLocalDay": "recutAutomatically",
};
