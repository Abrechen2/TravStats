import mapConfigRoutes from "./mapConfig";
import encryptedShareRoutes from "./encryptedShare";
import comparisonRoutes from "./comparison";
import comparisonPeerRoutes from "./comparisonPeer";
import federationAdmissionRoutes from "./federationAdmission";
import federationIdentityRoutes from "./federationIdentity";
import tripSharePeerRoutes from "./tripSharePeer";
import changeHistoryRoutes from "./changeHistory";
/**
 * The API mount table — the single source of truth for what is served
 * under /api/v1 and in which order.
 *
 * This used to be ~60 `app.use(...)` lines inline in index.ts. It moved
 * here so that the OpenAPI coverage guard (`services/openapi/coverage.ts`)
 * can walk exactly the same table the running app mounts. Enumerating
 * routes by re-parsing index.ts, or by hand-listing routers in a test,
 * both drift the moment someone adds a router — which is precisely the
 * failure this table exists to make impossible.
 *
 * ORDER IS SIGNIFICANT and load-bearing in several places; the comments
 * below record why. Express matches mounts in array order, so moving an
 * entry can silently change which router answers a request.
 */

import type { Router } from "express";

import authRoutes from "./auth";
import twoFactorRoutes from "./auth/twoFactor";
import passkeyRoutes from "./auth/passkeys";
import flightRoutes from "./flights";
import flightEntrySuggestionRoutes from "./flights/entrySuggestions";
import flightTrackRoutes from "./flights/track";
import flightLivePositionRoutes from "./flights/livePosition";
import flightReceiverTrackRoutes from "./flights/receiverTrack";
import flightTrackLineRoutes from "./flights/trackLines";
import flightObservedTimesRoutes from "./flights/observedTimes";
import flightBookingRoutes from "./flights/booking";
import flightBulkEditRoutes from "./flights/bulkEdit";
import domainBulkEditRoutes from "./domainBulkEdit";
import upcomingRoutes from "./upcoming";
import activityRoutes from "./activity";
import searchRoutes from "./search";
import dawarichStayRoutes from "./dawarichStays";
import inboxBulkRoutes from "./inboxBulk";
import locationSuggestionRoutes from "./locationSuggestions";
import gapCalendarRoutes from "./gapCalendar";
import locationCapabilitiesRoutes from "./locationCapabilities";
import photoJourneyRoutes from "./photoJourneys";
import tripSuggestionRoutes from "./tripSuggestions";
import documentLinkSuggestionRoutes from "./documentLinkSuggestions";
import provenanceRoutes from "./provenance";
import zoneCompletionRoutes from "./zoneCompletion";
import purposeRoutes from "./purpose";
import flightLookupRoutes from "./flightLookup";
import statsRoutes from "./stats";
import statsFlightInsightsRoutes from "./stats/flightInsights";
import statsCruiseInsightsRoutes from "./stats/cruiseInsights";
import statsNetworkRouteRoutes from "./stats/networkRoute";
import statsInsightRoutes from "./stats/insights";
import statsDomainRecordsRoutes from "./stats/domainRecords";
import statsCrossDomainRoutes from "./stats/crossDomain";
import statsYearsRoutes from "./stats/years";
import airportRoutes from "./airports";
import airlineLogoRoutes from "./airlineLogos";
import countryFlagRoutes from "./countryFlags";
import loginBackgroundRoutes from "./loginBackgrounds";
import achievementRoutes from "./achievements";
import evidenceRoutes from "./evidence";
import settingsRoutes from "./settings";
import mailIntakeRoutes from "./mailIntake";
import analyticsRoutes from "./analytics";
import uploadsRoutes from "./uploads";
import emailParseRoutes from "./emailParse";
import boardingpassParseRoutes from "./boardingpassParse";
import boardingpassMatchRoutes from "./boardingpassMatch";
import pdfParseRoutes from "./pdfParse";
import imageParseRoutes from "./imageParse";
import diagnosticExportRoutes from "./diagnosticExport";
import meExportRoutes from "./meExport";
import accountArchiveRoutes from "./accountArchive";
import lifeBookRoutes from "./lifeBook";
import setupRoutes from "./setup";
import versionRoutes from "./version";
import timeCurrentZoneRoutes from "./timeCurrentZone";
import adminRoutes from "./admin";
import backupRoutes from "./backup";
import pendingUpdatesRoutes from "./pendingUpdates";
import dataQualityFlagRoutes from "./dataQualityFlags";
import templateStatusRoutes from "./templateStatus";
import parserTemplatesRoutes from "./parserTemplates";
import trainingRoutes from "./training";
import tripsRoutes from "./trips";
import tripStatsRoutes from "./trips/tripStats";
import travplanRoutes from "./travplan";
import remotePlansRoutes from "./remotePlans";
import travtrackRoutes from "./travtrack";
import tripBookingRoutes from "./trips/tripBookings";
import bookingPackageRoutes from "./trips/bookingPackage";
import tripPackageRoutes from "./trips/tripPackage";
import tripExchangeRoutes from "./trips/tripExchange";
import tripEntrySuggestionRoutes from "./trips/entrySuggestions";
import tripStopRoutes from "./trips/tripStops";
import tripPhotoRoutes from "./trips/tripPhotos";
import tripPhotoSourceRoutes from "./trips/tripPhotoSources";
import tourRouteRoutes from "./trips/tourRoutes";
import tourLegRoutes from "./trips/tourLegs";
import tourRoutingRoutes from "./trips/tourRouting";
import tourTrackRoutes from "./trips/tourTracks";
import tourTrackArchiveRoutes from "./trips/tourTrackArchive";
import tourIndexRoutes from "./trips/tourIndex";
import tourPointRoutes from "./trips/tourPoints";
import tourKindRoutes from "./trips/tourKind";
import roadtripRoutes from "./roadtrips";
import tripExpenseRoutes from "./trips/tripExpenses";
import tripPackingRoutes from "./trips/tripPacking";
import tripRecordingRoutes from "./trips/tripRecording";
import stravaRoutes from "./integrations/strava";
import openDataRoutes from "./openData";
import immichTripRoutes from "./immich/tripAlbums";
import immichAssetProxyRoutes from "./immich/assetProxy";
import immichTripCoverRoutes from "./immich/tripCover";
import immichCoverSuggestionRoutes from "./immich/coverSuggestions";
import passwordResetRoutes from "./passwordReset";
import suggestionsRoutes from "./suggestions";
import portsRoutes from "./ports";
import shipsRoutes from "./ships";
import airlinesRoutes from "./airlines";
import aircraftRoutes from "./aircraft";
import cruisesRouter from "./cruises";
import cruiseRouteOverrideRoutes from "./cruises/routeOverride";
import railOperatorRouter from "./rail/operators";
import operatorMarksRouter from "./operators";
import mapDetailsRouter from "./mapDetails";
import railRouter from "./rail";
import railStationsRouter from "./rail/stations";
import railEntrySuggestionsRouter from "./rail/entrySuggestions";
import railLookupRouter from "./rail/lookup";
import railShareLinkRouter from "./rail/shareLink";
import railStatsRouter from "./rail/stats";
import railConnectionsRouter from "./rail/connections";
import railRoadtripConversionRouter from "./rail/roadtripConversion";
import busRouter from "./bus";
import {
  cruiseEntrySuggestionsRouter,
  ferryEntrySuggestionsRouter,
  placeEntrySuggestionsRouter,
  rentalEntrySuggestionsRouter,
} from "./domainEntrySuggestions";
import ferryRouter from "./ferry";
import ferryStatsRouter from "./ferry/stats";
import ferryRoadtripRouter from "./ferry/roadtrip";
import busEntrySuggestionsRouter from "./bus/entrySuggestions";
import busStatsRouter from "./bus/stats";
import rentalRouter from "./rental";
import rentalStationsRouter from "./rental/stations";
import rentalImportRouter from "./rental/import";
import rentalStatsRouter from "./rental/stats";
import rentalRemindersRouter from "./rental/reminders";
import rentalLinksRouter from "./rental/links";
import rentalProvidersRouter from "./rental/providers";
import cruiseTrackRoutes from "./cruises/tracks";
import { vesselRouter } from "./vessel/vesselRoutes";
import currenciesRouter from "./currencies";
import lodgingRouter from "./lodging";
import lodgingPhotoRouter from "./lodging/photos";
import placesRouter from "./places";
import placeCategoriesRouter from "./placeCategories";
import xlsxImportRouter from "./xlsxImport";
import checkinImportRouter from "./checkinImport";
import appImportRouter from "./appImport";
import entryPhotosRouter from "./entryPhotos";
import placeVisitPhotoAutoRouter from "./places/visitPhotoAuto";
import placeVisitPhotoRouter from "./places/visitPhotos";
import placeVisitDateSuggestionRouter from "./places/visitDateSuggestions";
import placeVisitPhotoSuggestionRouter from "./places/visitPhotoSuggestions";
import placeCoverRouter from "./places/placeCover";
import placeRelationsRouter from "./places/relations";
import placeMergeRouter from "./places/merge";
import placeCapturesRouter from "./places/captures";
import documentExtractValueRoutes from "./documents/extractValues";
import documentLinkRoutes from "./documents/links";
import entryTravellerRoutes from "./entryTravellers";
import placeListsRouter from "./placeLists";
import curatedListsRouter from "./placeLists/curated";
import smartListsRouter from "./placeLists/smart";
import lodgingChainsRouter from "./lodgingChains";
import lodgingMembershipsRouter from "./lodgingMemberships";
import loyaltyMembershipsRouter from "./loyaltyMemberships";
import lodgingImportRoutes from "./lodgingImport";
import placeImportRoutes from "./placeImport";
import importBatchRoutes from "./importBatches";
import companionRoutes from "./companions";
import noteRoutes from "./notes";
import sharingRoutes from "./sharing";
import sharingRemoteRoutes from "./sharingRemote";
import sharingConnectionsRoutes from "./sharingConnections";
import friendsRoutes from "./friends";
import shareLinkRoutes from "./shareLinks";
import passportOverrideRoutes from "./passportOverrides";
import publicShareLinkRoutes from "./publicShareLinks";
import calendarFeedRoutes from "./calendarFeed";
import calendarFeedPublicRoutes from "./calendarFeedPublic";
import tagRoutes from "./tags";
import openapiRoutes from "./openapi";
import importRoutes from "./import";
import pairingRoutes from "./pairing";
import devicePushRoutes from "./devicePush";
import appSettingsRoutes from "./appSettings";
import appPingRoutes from "./appPing";
import readinessRoutes from "./readiness";
import sourcesRoutes from "./sources";
import backgroundTasksRoutes from "./backgroundTasks";
import jobRoutes from "./jobs";
import geoRoutes from "./geo";
import geoServerRoutes from "./geoServer";
import documentRoutes from "./documents";
import tripPhotoWindowRoutes from "./tripPhotoWindows";
import geoExportRoutes from "./geoExport";
import syncRoutes from "./sync";
import syncPreconditionRoutes from "./syncPreconditions";
import dataQualityAfterCreateRoutes from "./dataQualityAfterCreate";
import suggestionsAfterWriteRoutes from "./suggestionsAfterWrite";

export interface ApiMount {
  /** Mount path, always absolute and always under /api/v1. */
  base: string;
  router: Router;
  /**
   * Stable identifier used by the OpenAPI coverage guard to classify a
   * mount. Must be unique across the table — several routers share a
   * `base`, so `base` alone cannot address an entry.
   */
  id: string;
}

export const apiMounts: ApiMount[] = [
  // The calendar subscription (forgejo#310) is asked with no session at all —
  // a calendar app sends a plain GET. FIRST, so no router mounted at `/api/v1`
  // with a router-wide `authenticate` can ever answer it with a 401.
  { id: "calendarFeedPublic", base: "/api/v1/calendar", router: calendarFeedPublicRoutes },
  { id: "map-config", base: "/api/v1/map-config", router: mapConfigRoutes },
  { id: "encrypted-share", base: "/api/v1/encrypted-share", router: encryptedShareRoutes },
  { id: "comparison", base: "/api/v1/comparison", router: comparisonRoutes },
  // The public key and origin, asked with no session by a server that was invited (spec 2026-11-07).
  { id: "federation-identity", base: "/api/v1/federation", router: federationIdentityRoutes },
  // A server that is not pinned yet asks to be admitted, with a user's invitation token (spec 2026-11-07 §6.2).
  {
    id: "federation-admission",
    base: "/api/v1/federation-admission",
    router: federationAdmissionRoutes,
  },
  { id: "comparison-peer", base: "/api/v1/comparison-peer", router: comparisonPeerRoutes },
  // Trip sharing across servers (spec 2026-10-20): signed server-to-server messages, 404 when off.
  { id: "trip-share-peer", base: "/api/v1/trip-share-peer", router: tripSharePeerRoutes },
  // Plans on another server, through the member's own account and a user connection (spec
  // 2026-11-02 §4): every route authenticates as the member's own user.
  { id: "remote-plans", base: "/api/v1/remote-plans", router: remotePlansRoutes },
  { id: "travplan", base: "/api/v1", router: travplanRoutes },
  // TravTrack, the own location history (TravTrack plan, phase 2): every path is
  // `/travtrack/...`, each route carries its own authentication and gate tier.
  { id: "travtrack", base: "/api/v1", router: travtrackRoutes },
  // OpenAPI spec + Swagger UI mounted FIRST so /api/v1/docs and
  // /api/v1/openapi.json don't fall through into authenticated routers.
  { id: "openapi", base: "/api/v1", router: openapiRoutes },
  // Public and unauthenticated, like the spec: the About section reads it before login.
  { id: "version", base: "/api/v1", router: versionRoutes },
  { id: "time-current-zone", base: "/api/v1/time", router: timeCurrentZoneRoutes },
  { id: "dawarichStays", base: "/api/v1/dawarich-stays", router: dawarichStayRoutes },
  { id: "inboxBulk", base: "/api/v1/inbox", router: inboxBulkRoutes },
  // What location history asks the user: country (E6) and journey (E7) questions.
  {
    id: "locationSuggestions",
    base: "/api/v1/location-suggestions",
    router: locationSuggestionRoutes,
  },
  // Where the logbook is silent, per day (spec 2026-11-22-gap-calendar).
  { id: "gapCalendar", base: "/api/v1/gap-calendar", router: gapCalendarRoutes },
  // What the Companion should record (TravTrack plan S4); answers every session.
  {
    id: "locationCapabilities",
    base: "/api/v1/location",
    router: locationCapabilitiesRoutes,
  },
  { id: "setup", base: "/api/v1/setup", router: setupRoutes },
  { id: "admin", base: "/api/v1/admin", router: adminRoutes },
  // Mounted BEFORE the generic /api/v1/auth routers so a future catch-all there
  // can never swallow the two-factor endpoints.
  { id: "auth.twoFactor", base: "/api/v1/auth/2fa", router: twoFactorRoutes },
  { id: "auth.passkeys", base: "/api/v1/auth/passkeys", router: passkeyRoutes },
  { id: "auth", base: "/api/v1/auth", router: authRoutes },
  { id: "auth.passwordReset", base: "/api/v1/auth", router: passwordResetRoutes },
  // Version preconditions (If-Match / baseVersion) on the Companion's edits
  // and deletes, forgejo#141. BEFORE every router it guards — flights, rail,
  // cruises, lodging, trips, tours, places; a request without a base version
  // passes through it untouched.
  { id: "syncPreconditions", base: "/api/v1", router: syncPreconditionRoutes },
  // Queues the inbox checks after a flight, ride, cruise, lodging or stay is
  // created (spec 2026-10-25 C3). Answers nothing — it listens for the
  // create's response — so it sits before the routers it watches.
  { id: "dataQualityAfterCreate", base: "/api/v1", router: dataQualityAfterCreateRoutes },
  // Re-judges the pending place suggestions after a visit, stay, flight or
  // trip write (forgejo#439). Listens only, like the line above.
  { id: "suggestionsAfterWrite", base: "/api/v1", router: suggestionsAfterWriteRoutes },
  // The incremental change feed, forgejo#141. Its only path is `/sync/...`.
  { id: "sync", base: "/api/v1", router: syncRoutes },
  // Kept originals (forgejo#116). At /api/v1 because the per-entry lists span
  // five prefixes (`/flights/:id/documents`, `/lodging/stays/:id/documents`,
  // ...); mounted BEFORE those routers so none of their `router.use` guards
  // (lodging's write-scope requirement, say) decides a document read. It has
  // no router-level middleware of its own, so passing through it is free.
  // "Take the values from this receipt": one POST under `/documents/:id`, in
  // its own file; mounted first so the documents router never sees the path.
  { id: "documents.extractValues", base: "/api/v1", router: documentExtractValueRoutes },
  { id: "documents.links", base: "/api/v1", router: documentLinkRoutes },
  { id: "entry.travellers", base: "/api/v1", router: entryTravellerRoutes },
  { id: "documents", base: "/api/v1", router: documentRoutes },
  // Trip photos on a stay, a flight and a cruise — read-only, on /api/v1 with
  // per-route middleware; the extra path segment keeps it off the `/:id` routes.
  { id: "tripPhotoWindows", base: "/api/v1", router: tripPhotoWindowRoutes },
  // GPX/KML downloads (forgejo#402): a flight or cruise track, a ride's line,
  // places as waypoints. Before `places`, whose '/:id' would answer
  // `/places/export` as a place; per-route middleware, like the entry above.
  { id: "geoExport", base: "/api/v1", router: geoExportRoutes },
  // Before `flights`, whose `GET /:id` would otherwise take the word
  // "entry-suggestions" for a flight id.
  {
    id: "flights.entrySuggestions",
    base: "/api/v1/flights",
    router: flightEntrySuggestionRoutes,
  },
  // Trip, tags and companions over a selection (forgejo#217) — before
  // `flights` too, for the same reason.
  { id: "flights.bulkEdit", base: "/api/v1/flights", router: flightBulkEditRoutes },
  // The same for rail, bus, ferry, rentals, cruises and stays (forgejo#405 A4);
  // full paths on /api/v1, BEFORE the domain routers whose '/:id' would take "bulk-edit".
  { id: "domainBulkEdit", base: "/api/v1", router: domainBulkEditRoutes },
  // Recorded lines for the map (forgejo#312) — before `flights`, same reason.
  { id: "flights.trackLines", base: "/api/v1/flights", router: flightTrackLineRoutes },
  { id: "flights", base: "/api/v1/flights", router: flightRoutes },
  // What a paired phone sends about a flight (forgejo#193/#194) — satellites
  // at the same prefix, the `cruises.tracks` pattern: flights.ts is frozen.
  { id: "flights.livePosition", base: "/api/v1/flights", router: flightLivePositionRoutes },
  { id: "flights.receiverTrack", base: "/api/v1/flights", router: flightReceiverTrackRoutes },
  { id: "flights.track", base: "/api/v1/flights", router: flightTrackRoutes },
  { id: "flights.observedTimes", base: "/api/v1/flights", router: flightObservedTimesRoutes },
  // A flight's booking and its segments (forgejo#218/#219).
  { id: "flights.booking", base: "/api/v1/flights", router: flightBookingRoutes },
  // The dashboard tab strip's "next up" line — one route for every domain,
  // so the strip never depends on which tab happens to have loaded.
  { id: "upcoming", base: "/api/v1/upcoming", router: upcomingRoutes },
  // The dashboard "Aktivität" list: one merged, cursor-paged feed of every domain.
  { id: "activity", base: "/api/v1/activity", router: activityRoutes },
  // One query across every domain (forgejo#403); web header + Companion.
  { id: "search", base: "/api/v1/search", router: searchRoutes },
  { id: "photoJourneys", base: "/api/v1/photo-journeys", router: photoJourneyRoutes },
  // The cross-domain trip-suggestion engine's inbox tab (owner, 2026-09-26).
  { id: "tripSuggestions", base: "/api/v1/trip-suggestions", router: tripSuggestionRoutes },
  {
    id: "documentLinkSuggestions",
    base: "/api/v1/document-link-suggestions",
    router: documentLinkSuggestionRoutes,
  },
  // "Aus der Erinnerung" marks and the contradiction notices (spec 2026-11-22-remembered-facts).
  { id: "provenance", base: "/api/v1/provenance", router: provenanceRoutes },
  // Zone completion of existing entries (spec 2026-12-11-zone-completeness, job 2).
  { id: "zoneCompletion", base: "/api/v1/zone-completion", router: zoneCompletionRoutes },
  { id: "purpose", base: "/api/v1/purpose", router: purposeRoutes },
  { id: "flightLookup", base: "/api/v1/flight-lookup", router: flightLookupRoutes },
  // One arc of the globe (forgejo#132 item 9). Its own base because
  // `routes/stats.ts` may not grow; it brings that router's middlewares along.
  {
    id: "stats.networkRoute",
    base: "/api/v1/stats/network/route",
    router: statsNetworkRouteRoutes,
  },
  // Flight insights (forgejo#256), on their own base for the same reason.
  {
    id: "stats.flightInsights",
    base: "/api/v1/stats/flight-insights",
    router: statsFlightInsightsRoutes,
  },
  // Cruise insights (forgejo#257), likewise.
  {
    id: "stats.cruiseInsights",
    base: "/api/v1/stats/cruise-insights",
    router: statsCruiseInsightsRoutes,
  },
  // The statistics expansion (forgejo#258/#259/#260/#264), likewise beside
  // the frozen stats router rather than in it.
  { id: "stats.insights", base: "/api/v1/stats/insights", router: statsInsightRoutes },
  // forgejo#265 — records beyond flights; the same reason as the route above.
  {
    id: "stats.domainRecords",
    base: "/api/v1/stats/domain-records",
    router: statsDomainRecordsRoutes,
  },
  // forgejo#399 — cross-domain statistics; the same reason as the route above.
  {
    id: "stats.crossDomain",
    base: "/api/v1/stats/cross-domain",
    router: statsCrossDomainRoutes,
  },
  // Distance per year and month (the statistics page's "Jahre" cards); same reason again.
  { id: "stats.years", base: "/api/v1/stats/years", router: statsYearsRoutes },
  { id: "stats", base: "/api/v1/stats", router: statsRoutes },
  // The user's own verdicts on passport countries (forgejo#308).
  { id: "passportOverrides", base: "/api/v1/passport/overrides", router: passportOverrideRoutes },
  { id: "airports", base: "/api/v1/airports", router: airportRoutes },
  { id: "airlineLogos", base: "/api/v1/airline-logos", router: airlineLogoRoutes },
  { id: "countryFlags", base: "/api/v1/country-flags", router: countryFlagRoutes },
  // Sign-in decoration. Its two GETs are deliberately unauthenticated — the
  // page that reads them is what a visitor sees BEFORE a session exists.
  { id: "loginBackgrounds", base: "/api/v1/login-backgrounds", router: loginBackgroundRoutes },
  { id: "achievements", base: "/api/v1/achievements", router: achievementRoutes },
  // "Which entries produced this number" — plumbing only until Task 5 wires
  // a resolver (task-3-brief.md); every metric/ranking request 404s until then.
  { id: "evidence", base: "/api/v1/evidence", router: evidenceRoutes },
  { id: "settings", base: "/api/v1/settings", router: settingsRoutes },
  // Booking mails picked up from a mailbox (forgejo#313); every route authenticates itself.
  { id: "mailIntake", base: "/api/v1/mail-intake", router: mailIntakeRoutes },
  { id: "analytics", base: "/api/v1/analytics", router: analyticsRoutes },
  { id: "uploads", base: "/api/v1/uploads", router: uploadsRoutes },
  { id: "emailParse", base: "/api/v1", router: emailParseRoutes },
  { id: "boardingpassParse", base: "/api/v1", router: boardingpassParseRoutes },
  { id: "boardingpassMatch", base: "/api/v1/boardingpass", router: boardingpassMatchRoutes },
  { id: "pdfParse", base: "/api/v1", router: pdfParseRoutes },
  { id: "imageParse", base: "/api/v1", router: imageParseRoutes },
  { id: "diagnosticExport", base: "/api/v1", router: diagnosticExportRoutes },
  { id: "meExport", base: "/api/v1/me", router: meExportRoutes },
  // Moving one account to another server as a ZIP (forgejo#433).
  { id: "accountArchive", base: "/api/v1/me/account-archive", router: accountArchiveRoutes },
  // The life book: one offline HTML chronicle of the logbook.
  { id: "lifeBook", base: "/api/v1/me/life-book", router: lifeBookRoutes },
  // Every edited value of a travel entry, and restoring one (spec 2026-11-22-change-history).
  { id: "changeHistory", base: "/api/v1/change-history", router: changeHistoryRoutes },
  { id: "parserTemplates", base: "/api/v1/parser-templates", router: parserTemplatesRoutes },
  { id: "backup", base: "/api/v1/backup", router: backupRoutes },
  { id: "pendingUpdates", base: "/api/v1/pending-updates", router: pendingUpdatesRoutes },
  // The other half of the Posteingang: questions about a record rather than a
  // provider's proposed field values. Own prefix, own table — see the router's
  // header for why it is not a generalised PendingFlightUpdate.
  { id: "dataQualityFlags", base: "/api/v1/data-quality-flags", router: dataQualityFlagRoutes },
  { id: "templateStatus", base: "/api/v1/template-status", router: templateStatusRoutes },
  { id: "training", base: "/api/v1/training", router: trainingRoutes },
  // Before `trips`, whose `GET /trips/:id` would otherwise take the word
  // "entry-suggestions" for a trip id.
  {
    id: "trips.entrySuggestions",
    base: "/api/v1/trips",
    router: tripEntrySuggestionRoutes,
  },
  // Bookings (#356): split out of trips.ts; BEFORE it, so `/trips/bookings`
  // is never read as a trip id.
  { id: "trips.bookings", base: "/api/v1", router: tripBookingRoutes },
  // A booking as a package (forgejo#430), same reason.
  { id: "trips.bookingPackage", base: "/api/v1", router: bookingPackageRoutes },
  // Package tours → trips (plan 2026-10-09 P3), same reason.
  { id: "trips.package", base: "/api/v1", router: tripPackageRoutes },
  // One trip as a `.travstats` file (spec 2026-10-09 S3), same reason.
  { id: "trips.exchange", base: "/api/v1", router: tripExchangeRoutes },
  // `/trips/stats` before `/trips/:id`, which would read "stats" as a trip id.
  { id: "tripStats", base: "/api/v1", router: tripStatsRoutes },
  { id: "trips", base: "/api/v1", router: tripsRoutes },
  // Stops + journal, and photos + cover: split out of trips.ts (forgejo#59).
  // Mounted directly after `trips`, before every other satellite, so Express
  // meets these routes in exactly the order it did when they lived in trips.ts.
  { id: "tripStops", base: "/api/v1", router: tripStopRoutes },
  // The per-trip travel-local day re-cut (ADR 0004 §8): preview, apply, undo.
  { id: "tripPhotos", base: "/api/v1", router: tripPhotoRoutes },
  { id: "tripPhotoSources", base: "/api/v1", router: tripPhotoSourceRoutes },
  // The Companion's trip recording (forgejo#316): private, never shared.
  { id: "tripRecording", base: "/api/v1", router: tripRecordingRoutes },
  // Tour route sections — same-prefix satellite router, same pattern as
  // cruises.routeOverride above — split out of trips.ts once that file
  // crossed the 800-line max. Mounted right after `trips` so `/trips/:id`
  // still resolves to the main router first.
  { id: "tourRoutes", base: "/api/v1", router: tourRouteRoutes },
  // Leg overrides — same-prefix satellite router, split out of tourRoutes
  // once that file crossed the 400-line ideal ceiling on its own. Mounted
  // right after `tourRoutes` for the same reason that one follows `trips`.
  { id: "tourLegs", base: "/api/v1", router: tourLegRoutes },
  // Provider-routing endpoints (task 6, phase 3) — same-prefix satellite
  // router, split out of `tourLegs.ts` once it grew past the 400-line ideal
  // ceiling. Mounted right after `tourLegs` for the same reason it follows
  // `tourRoutes`.
  { id: "tourRouting", base: "/api/v1", router: tourRoutingRoutes },
  // Recorded tracks (task 4, phase 3b) — same-prefix satellite router, split
  // out alongside the others above. Mounted right after `tourRouting`, last
  // among the tour satellites: the plan originally said "after tourLegs",
  // written before `tourRouting` existed; this ordering is a controller
  // ruling made when `tourRouting` landed first.
  { id: "tourTracks", base: "/api/v1", router: tourTrackRoutes },
  // Recordings as GPX files and ZIPs, out and back in (2.7).
  { id: "tourTrackArchive", base: "/api/v1", router: tourTrackArchiveRoutes },
  // Dashboard-wide tour listing + batch geometry (task 1, phase 4) — NOT
  // trip-scoped like the four satellites above, so it cannot reuse their
  // `/trips/:id/...` prefix pattern for ownership; mounted last among the
  // tour satellites so it never shadows a more specific `/trips/:id/...`
  // route above it.
  { id: "tourIndex", base: "/api/v1", router: tourIndexRoutes },
  // The point list of a standalone tour. After `tourIndex` because it is
  // the same family, and its one path (`/tours/:routeId/points`) collides
  // with nothing above it.
  { id: "tourPoints", base: "/api/v1", router: tourPointRoutes },
  // Moving a row between the tour and roadtrip pages (2.7). Its paths end in
  // `/kind`, so they collide with nothing above.
  { id: "tourKind", base: "/api/v1", router: tourKindRoutes },
  // Roadtrips (2.7): list, detail, creation and the station list. The rest of
  // a roadtrip — legs, tracks, geometry — is the `/tours/:routeId` family.
  { id: "roadtrips", base: "/api/v1", router: roadtripRoutes },
  // Expenses (forgejo#140) on a trip, a roadtrip or any section. Every path
  // ends in `/expenses` or `/expenses/:expenseId`, so they shadow nothing above.
  { id: "tripExpenses", base: "/api/v1", router: tripExpenseRoutes },
  // A trip's packing list (Companion audit 2026-10-23). Its paths end in
  // `/packing`, so they shadow nothing above.
  { id: "tripPacking", base: "/api/v1", router: tripPackingRoutes },
  // Strava (2.7): the OAuth round trip, the activity list and the imports.
  // Its `/tours/...` paths end in `/strava`, so they shadow nothing above.
  { id: "strava", base: "/api/v1", router: stravaRoutes },
  // Open data (2.7): weather, planned elevation, Wikipedia, OSM enrichment.
  // Every path ends in a segment no other router uses (`/weather`,
  // `/planned-profile`, `/wikipedia`, `/enrich`), so it shadows nothing.
  { id: "openData", base: "/api/v1", router: openDataRoutes },
  { id: "immich.tripAlbums", base: "/api/v1", router: immichTripRoutes },
  { id: "immich.assetProxy", base: "/api/v1", router: immichAssetProxyRoutes },
  { id: "immich.tripCover", base: "/api/v1", router: immichTripCoverRoutes },
  { id: "immich.coverSuggestions", base: "/api/v1", router: immichCoverSuggestionRoutes },
  { id: "suggestions", base: "/api/v1/suggestions", router: suggestionsRoutes },
  { id: "ports", base: "/api/v1/ports", router: portsRoutes },
  { id: "ships", base: "/api/v1/ships", router: shipsRoutes },
  { id: "airlines", base: "/api/v1/airlines", router: airlinesRoutes },
  { id: "aircraft", base: "/api/v1/aircraft", router: aircraftRoutes },
  // The form's chips from the user's own cruises (forgejo#405); mounts FIRST: '/:id' would take it.
  {
    id: "cruises.entrySuggestions",
    base: "/api/v1/cruises/entry-suggestions",
    router: cruiseEntrySuggestionsRouter,
  },
  { id: "cruises", base: "/api/v1/cruises", router: cruisesRouter },
  // Same-prefix satellite router, same pattern as authRoutes + passwordResetRoutes
  // above — split out of cruises.ts once that file crossed the 800-line max.
  { id: "cruises.routeOverride", base: "/api/v1/cruises", router: cruiseRouteOverrideRoutes },
  // Train journeys (spec 2026-09-25-rail-domain). Out of beta since 2.7.0-rc.20.
  // The catalogue typeahead and the train lookup mount FIRST on the same
  // prefix: the journey router's '/:id' would otherwise answer them as a 404.
  { id: "rail.operators", base: "/api/v1/rail/operators", router: railOperatorRouter },
  // Operator logos for the map cards, every journey domain (forgejo#323).
  { id: "operators", base: "/api/v1/operators", router: operatorMarksRouter },
  // Rich map details (2026-10-21): subject pictures and a station's Wikipedia opening.
  { id: "mapDetails", base: "/api/v1/map-details", router: mapDetailsRouter },
  { id: "rail.stations", base: "/api/v1/rail/stations", router: railStationsRouter },
  { id: "rail.lookup", base: "/api/v1/rail/lookup", router: railLookupRouter },
  { id: "rail.shareLink", base: "/api/v1/rail/share-link", router: railShareLinkRouter },
  { id: "rail.stats", base: "/api/v1/rail/stats", router: railStatsRouter },
  { id: "rail.connections", base: "/api/v1/rail/connections", router: railConnectionsRouter },
  {
    id: "rail.entrySuggestions",
    base: "/api/v1/rail/entry-suggestions",
    router: railEntrySuggestionsRouter,
  },
  {
    id: "rail.roadtripConversion",
    base: "/api/v1/rail/roadtrip-conversion",
    router: railRoadtripConversionRouter,
  },
  { id: "rail", base: "/api/v1/rail", router: railRouter },
  // Bus rides (spec 2026-10-07-bus-domain-design).
  // Mounts FIRST on its prefix: the bus router's '/:id' would answer it as a 404.
  {
    id: "bus.entrySuggestions",
    base: "/api/v1/bus/entry-suggestions",
    router: busEntrySuggestionsRouter,
  },
  { id: "bus.stats", base: "/api/v1/bus/stats", router: busStatsRouter },
  { id: "bus", base: "/api/v1/bus", router: busRouter },
  // Mounts before the ferry router: its '/:id' would answer "stats" as a 404.
  {
    id: "ferry.entrySuggestions",
    base: "/api/v1/ferry/entry-suggestions",
    router: ferryEntrySuggestionsRouter,
  },
  { id: "ferry.stats", base: "/api/v1/ferry/stats", router: ferryStatsRouter },
  { id: "ferry.roadtrip", base: "/api/v1/ferry", router: ferryRoadtripRouter },
  { id: "ferry", base: "/api/v1/ferry", router: ferryRouter },
  // Car rentals (spec 2026-10-01-rental-domain-design). Sub-routers mount FIRST: '/:id' would answer them as a 404.
  { id: "rental.stations", base: "/api/v1/rentals/stations", router: rentalStationsRouter },
  {
    id: "rental.entrySuggestions",
    base: "/api/v1/rentals/entry-suggestions",
    router: rentalEntrySuggestionsRouter,
  },
  { id: "rental.providers", base: "/api/v1/rentals/providers", router: rentalProvidersRouter },
  { id: "rental.import", base: "/api/v1/rentals/import", router: rentalImportRouter },
  { id: "rental.stats", base: "/api/v1/rentals/stats", router: rentalStatsRouter },
  {
    id: "rental.reminders",
    base: "/api/v1/rentals/invoice-reminders",
    router: rentalRemindersRouter,
  },
  { id: "rental.links", base: "/api/v1/rentals", router: rentalLinksRouter },
  { id: "rental", base: "/api/v1/rentals", router: rentalRouter },
  // Recorded tracks of a cruise (2.7) — the same satellite pattern.
  { id: "cruises.tracks", base: "/api/v1/cruises", router: cruiseTrackRoutes },
  { id: "cruises.vessel", base: "/api/v1/cruises", router: vesselRouter("cruise") },
  { id: "currencies", base: "/api/v1/currencies", router: currenciesRouter },
  // Photographs of the house — same prefix, own file. Mounted FIRST for the
  // same reason the visit-photo router is: relying on segment counts to keep
  // two routers on one prefix apart is a rule nobody can see.
  { id: "lodging.photos", base: "/api/v1/lodging", router: lodgingPhotoRouter },
  { id: "lodging", base: "/api/v1/lodging", router: lodgingRouter },
  // Photo proof for a visit — same prefix, own file, split out before places.ts
  // approaches the 800-line max. Mounted first so nothing depends on segment
  // counts to keep the two routers apart.
  {
    id: "places.entrySuggestions",
    base: "/api/v1/places/entry-suggestions",
    router: placeEntrySuggestionsRouter,
  },
  // Automatic photo links — before visitPhotos, whose `/photos/:photoId` would read "auto".
  // Photos linked to flights, stays, journeys, rentals, cruise stops and roadtrip stations.
  { id: "entryPhotos", base: "/api/v1/entry-photos", router: entryPhotosRouter },
  { id: "places.visitPhotoAuto", base: "/api/v1/places", router: placeVisitPhotoAutoRouter },
  { id: "places.visitPhotos", base: "/api/v1/places", router: placeVisitPhotoRouter },
  // Dates the add-visit form can offer — same prefix, own file, same reason.
  {
    id: "places.visitDateSuggestions",
    base: "/api/v1/places",
    router: placeVisitDateSuggestionRouter,
  },
  // Photographs a visit could link — same prefix, own file, same reason.
  {
    id: "places.visitPhotoSuggestions",
    base: "/api/v1/places",
    router: placeVisitPhotoSuggestionRouter,
  },
  // The place page's lead photograph — same prefix, own file, same reason.
  { id: "places.cover", base: "/api/v1/places", router: placeCoverRouter },
  // What hangs off a place, counted — for the delete and merge questions.
  { id: "places.related", base: "/api/v1/places", router: placeRelationsRouter },
  // Folding a duplicate into a place (forgejo#232).
  { id: "places.merge", base: "/api/v1/places", router: placeMergeRouter },
  // Unnamed positions from the Companion (companion#90) — before places.ts, whose
  // `GET /:id` would swallow "captures".
  { id: "places.captures", base: "/api/v1/places", router: placeCapturesRouter },
  { id: "places", base: "/api/v1/places", router: placesRouter },
  { id: "placeCategories", base: "/api/v1/place-categories", router: placeCategoriesRouter },
  { id: "xlsxImport", base: "/api/v1/xlsx-import", router: xlsxImportRouter },
  { id: "checkinImport", base: "/api/v1/checkin-import", router: checkinImportRouter },
  { id: "appImport", base: "/api/v1/app-import", router: appImportRouter },
  // Curated checklists mount FIRST on the same path: '/curated' would
  // otherwise be captured by the lists router's '/:id' and answered 404.
  { id: "placeLists.curated", base: "/api/v1/place-lists/curated", router: curatedListsRouter },
  { id: "placeLists.smart", base: "/api/v1/place-lists/smart", router: smartListsRouter },
  { id: "placeLists", base: "/api/v1/place-lists", router: placeListsRouter },
  { id: "lodgingChains", base: "/api/v1/lodging-chains", router: lodgingChainsRouter },
  {
    id: "lodgingMemberships",
    base: "/api/v1/lodging-memberships",
    router: lodgingMembershipsRouter,
  },
  // Every domain's loyalty cards (2.7). Same rows as lodging-memberships.
  {
    id: "loyaltyMemberships",
    base: "/api/v1/loyalty-memberships",
    router: loyaltyMembershipsRouter,
  },
  { id: "lodgingImport", base: "/api/v1/lodging-import", router: lodgingImportRoutes },
  { id: "placeImport", base: "/api/v1/place-import", router: placeImportRoutes },
  { id: "importBatches", base: "/api/v1/import-batches", router: importBatchRoutes },
  { id: "companions", base: "/api/v1/companions", router: companionRoutes },
  // Standalone notes (forgejo#137).
  { id: "notes", base: "/api/v1/notes", router: noteRoutes },
  // Shared trips (design 2026-10-09): consent, companion link, share, leave.
  // People on other servers (spec 2026-10-20 F-S4b). BEFORE `/sharing`, whose router would
  // otherwise authenticate the request first and then fall through to this one.
  { id: "sharingRemote", base: "/api/v1/sharing/remote", router: sharingRemoteRoutes },
  // User connections (spec 2026-11-02 §5): also before `/sharing`.
  {
    id: "sharingConnections",
    base: "/api/v1/sharing/connections",
    router: sharingConnectionsRoutes,
  },
  { id: "sharing", base: "/api/v1/sharing", router: sharingRoutes },
  // Friends (spec 2026-11-08 §11.4): one connection per person, local or remote.
  { id: "friends", base: "/api/v1/friends", router: friendsRoutes },
  // Public share links (forgejo#281): the owner's list/preview/create/revoke,
  // and the unauthenticated side a link's page asks with its token.
  { id: "shareLinks", base: "/api/v1/share-links", router: shareLinkRoutes },
  { id: "publicShareLinks", base: "/api/v1/public/share-links", router: publicShareLinkRoutes },
  // The owner's side of the calendar subscription (forgejo#310).
  { id: "calendarFeed", base: "/api/v1/calendar-feed", router: calendarFeedRoutes },
  { id: "tags", base: "/api/v1/tags", router: tagRoutes },
  { id: "import", base: "/api/v1/import", router: importRoutes },
  { id: "pairing", base: "/api/v1/pairing", router: pairingRoutes },
  // The paired phone's push registration (TravStats#156).
  { id: "devicePush", base: "/api/v1/devices", router: devicePushRoutes },
  { id: "appSettings", base: "/api/v1/app-settings", router: appSettingsRoutes },
  // The Companion's anonymous usage ping, relayed under the instance's usage-stats consent.
  { id: "appPing", base: "/api/v1/app-ping", router: appPingRoutes },
  // Setup & readiness: what is missing now, what an update changed (spec 2026-11-14).
  { id: "readiness", base: "/api/v1/readiness", router: readinessRoutes },
  { id: "sources", base: "/api/v1/sources", router: sourcesRoutes },
  { id: "backgroundTasks", base: "/api/v1/background-tasks", router: backgroundTasksRoutes },
  { id: "geo-server", base: "/api/v1/geo-server", router: geoServerRoutes },
  { id: "geo", base: "/api/v1/geo", router: geoRoutes },
  // Background jobs a long-running request started (backup, restore, import, scans).
  { id: "jobs", base: "/api/v1/jobs", router: jobRoutes },
];
