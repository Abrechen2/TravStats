/**
 * Path registration entry point.
 *
 * Importing this module has the side effect of registering every
 * documented endpoint on the shared registry. It is split per domain
 * because a single file cannot hold the full surface inside the 800-line
 * limit — the previous single `paths.ts` was already at 681 lines while
 * covering 18 of 326 endpoints.
 *
 * Adding a domain means adding a module here. Forgetting to is caught by
 * `openapi.coverage.test.ts`, not by review.
 */

import "./shared";
import "./parserTemplateExport";

import "./flights";
import "./gapCalendar";
import "./coverSuggestions";
import "./trips";
import "./tripStats";
import "./tripBookings";
import "./bookingPackage";
import "./tripPackage";
import "./tripExchange";
import "./tours";
import "./sectionDelete";
import "./rerouteRuns";
import "./tourTracks";
import "./tourIndex";
import "./roadtrips";
import "./tripPhotoSources";
import "./tripExpenses";
import "./tripRecording";
import "./geoExport";
import "./companionData";
import "./locationProvider";
import "./trackGap";
import "./instanceBackup";
import "./strava";
import "./openData";
import "./operators";
import "./mapDetails";
import "./companions";
import "./sharingRemote";
import "./sharingConnections";
import "./friends";
import "./airports";
import "./stats";
import "./statsNoOwnClient";
import "./statsPage";
import "./statsCo2";
import "./statsNetworkRoute";
import "./statsInsights";
import "./parsing";
import "./webdavSync";
import "./training";
import "./tokens";
import "./cruises";
import "./rail";
import "./railLookup";
import "./railShareLink";
import "./railStats";
import "./busStats";
import "./statsPoster";
import "./statsHero";
import "./statsDomainRecords";
import "./statsCrossDomain";
import "./statsYears";
import "./railEntrySuggestions";
import "./railRoadtripConversion";
import "./bus";
import "./ferry";
import "./ferryStats";
import "./busEntrySuggestions";
import "./domainEntrySuggestions";
import "./rental";
import "./cruiseTracks";
import "./vessel";
import "./flightDevice";
import "./flightBooking";
import "./flightBulkEdit";
import "./domainBulkEdit";
import "./lodging";
import "./lodgingRatingCategories";
import "./loyalty";
import "./settings";
import "./appSettings";
import "./calendarSources";
import "./suggestionPlugins";
import "./places";
import "./smartLists";
import "./placeVisitPhotoAuto";
import "./photoChoices";
import "./entryPhotos";
import "./placeCategories";
import "./placePhotos";
import "./placeRelations";
import "./placeCaptures";
import "./operations";
import "./dataQuality";
import "./accounts";
import "./accountArchive";
import "./lifeBook";
import "./changeHistory";
import "./integrations";
import "./receiptUpload";
import "./lodgingImport";
import "./galleryDays";
import "./photoJourneys";
import "./tripSuggestions";
import "./sharing";
import "./sharingCompanions";
import "./sharingLink";
import "./sharingPending";
import "./sharingBusiness";
import "./comparison";
import "./comparisonInviteLinks";
import "./shareLinks";
import "./calendarFeed";
import "./catalog";
import "./misc";
import "./countryFlags";
import "./loginBackgrounds";
import "./externalServices";
import "./mailIntake";
import "./mailImportResults";
import "./readiness";
import "./sources";
import "./backgroundTasks";
import "./runtime";
import "./xlsxImport";
import "./checkinImport";
import "./appImport";
import "./settingsRouting";
import "./documents";
import "./documentLinkSuggestions";
import "./provenance";
import "./zoneCompletion";
import "./purpose";
import "./notes";
import "./passportOverrides";
import "./jobs";
import "./placeImportResolve";
import "./timeMigration";
import "./recoveryKey";
import "./federationConnectionFile";
import "./federationIdentity";
import "./sync";

import "./dawarichStays";
import "./dawarichStayIdentity";
import "./dawarichStayCustomers";
import "./locationSuggestions";

import "./travplan";
import "./travplanDocuments";
import "./remotePlans";
import "./travtrack";
import "./travtrackDay";
import "./travtrackDaySources";
import "./travtrackPlaces";
import "./timeAtPlaces";
import "./travtrackLegs";
import "./travtrackCleanup";
import "./travtrackTourFromTrack";
import "./travtrackDiagnostics";
import "./travtrackExplored";
import "./travtrackMonths";
import "./travtrackImports";
import "./travtrackDawarichCopy";
import "./travtrackSources";
import "./travtrackShare";
import "./travtrackViews";

import "./geoServer";
import "./mapConfig";
