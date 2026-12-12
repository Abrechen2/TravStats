/** Explicit acyclic travel graph. No User/Settings/auth/operational tables are traversed. */
export interface NodeSpec {
  model: string;
  domain?: string;
  category?: "personal" | "photos" | "documents" | "costs";
  date?: string;
  zone?: string;
  /** Column values a row must carry to leave its owner at all, whatever the grant says. */
  only?: Record<string, string>;
  relations?: Record<string, NodeSpec>;
}
const companion: NodeSpec = { model: "Companion", category: "personal" };
const links = (model: string): NodeSpec => ({
  model,
  category: "personal",
  relations: { companion },
});
const place: NodeSpec = { model: "Place" };
const port: NodeSpec = { model: "Port" };
const lodging: NodeSpec = {
  model: "Lodging",
  relations: {
    chain: { model: "LodgingChain" },
    photos: { model: "LodgingPhoto", category: "photos" },
  },
};
export const TRAVEL_GRAPH: Record<string, NodeSpec> = {
  flights: {
    model: "Flight",
    domain: "flight",
    date: "departureTime",
    zone: "depTimezone",
    relations: { track: { model: "FlightTrack" }, companionLinks: links("FlightCompanion") },
  },
  cruises: {
    model: "Cruise",
    domain: "cruise",
    date: "startDate",
    relations: {
      ship: { model: "Ship" },
      departurePort: port,
      arrivalPort: port,
      stops: { model: "CruiseStop", relations: { port } },
      legs: { model: "CruiseLeg", relations: { fromPort: port, toPort: port } },
      tracks: { model: "CruiseTrack" },
      legRoutes: { model: "CruiseLegRoute" },
      companionLinks: links("CruiseCompanion"),
    },
  },
  railJourneys: {
    model: "RailJourney",
    domain: "rail",
    date: "departureTime",
    zone: "depTimezone",
    relations: {
      depStation: { model: "RailStation" },
      arrStation: { model: "RailStation" },
      companionLinks: links("RailJourneyCompanion"),
    },
  },
  busJourneys: {
    model: "BusJourney",
    domain: "bus",
    date: "departureTime",
    zone: "depTimezone",
    relations: { companionLinks: links("BusJourneyCompanion") },
  },
  ferryJourneys: {
    model: "FerryJourney",
    domain: "ferry",
    date: "departureTime",
    zone: "depTimezone",
    relations: { companionLinks: links("FerryJourneyCompanion") },
  },
  rentalBookings: {
    model: "RentalBooking",
    domain: "rental",
    date: "pickupTime",
    zone: "pickupTimezone",
    relations: {
      pickupAirport: { model: "Airport" },
      returnAirport: { model: "Airport" },
      companionLinks: links("RentalBookingCompanion"),
    },
  },
  lodgingStays: {
    model: "LodgingStay",
    domain: "lodging",
    date: "checkInDate",
    relations: { lodging, companionLinks: links("LodgingStayCompanion") },
  },
  lodgings: { ...lodging, domain: "lodging" },
  lodgingChains: { model: "LodgingChain", domain: "lodging" },
  places: { ...place, domain: "poi" },
  placeExternalRefs: { model: "PlaceExternalRef", domain: "poi" },
  placeVisits: {
    model: "PlaceVisit",
    domain: "poi",
    date: "visitedAt",
    zone: "visitedZone",
    relations: { place, photos: { model: "PlaceVisitPhoto", category: "photos" } },
  },
  placeLists: {
    model: "PlaceList",
    domain: "poi",
    relations: { entries: { model: "PlaceListEntry", relations: { place } } },
  },
  tourRoutes: {
    model: "TripRoute",
    domain: "roadtrip",
    date: "tourDate",
    relations: {
      stops: { model: "TripStop", relations: { place } },
      legs: { model: "TripRouteLeg" },
      tracks: { model: "TripRouteTrack" },
    },
  },
  trips: {
    model: "Trip",
    date: "startDay",
    relations: {
      stops: { model: "TripStop", relations: { place } },
      journalEntries: {
        model: "TripJournalEntry",
        category: "personal",
        relations: {
          photos: {
            model: "JournalEntryPhoto",
            category: "photos",
            relations: { tripPhoto: { model: "TripPhoto", category: "photos" } },
          },
        },
      },
      photos: { model: "TripPhoto", category: "photos" },
      immichAlbums: { model: "TripImmichAlbum", category: "photos" },
      companionLinks: links("TripCompanion"),
    },
  },
  bookings: { model: "Booking" },
  tripExpenses: { model: "TripExpense", category: "costs", date: "date" },
  companions: companion,
  loyaltyMemberships: {
    model: "LoyaltyMembership",
    category: "personal",
    relations: {
      chains: { model: "LodgingMembershipChain", relations: { chain: { model: "LodgingChain" } } },
      lodgings: { model: "LodgingMembershipLodging", relations: { lodging } },
    },
  },
  documents: { model: "Document", category: "documents", date: "issuedOn" },
  // A private note never leaves its owner (forgejo#146); only a shareable one may be compared.
  notes: {
    model: "Note",
    category: "personal",
    date: "occurredAt",
    zone: "occurredZone",
    only: { visibility: "shareable" },
  },
  receiptUploads: { model: "ReceiptUpload", category: "documents" },
  countryDays: { model: "CountryDay", date: "date" },
  photoJourneys: { model: "PhotoJourney", date: "startDate" },
  dawarichStays: { model: "DawarichStay", date: "startAt", zone: "zone" },
  userAchievements: {
    model: "UserAchievement",
    relations: { achievement: { model: "Achievement" } },
  },
};

/** Non-travel User relations: credentials, configuration, workflow and delivery bookkeeping. */
export const NON_TRAVEL_RELATIONS = [
  // The dated home zone and day-rule spans describe this server's account, not a record.
  "homeZoneSpans",
  "dayRuleSpans",
  // The upgrade's one-time whole-history re-cut: this server's job state, not a record.
  "travelDayRecut",
  // A zone-completion dry run is a before-image of this server's rows with a token bound to them.
  "zoneCompletionRuns",
  // The change history stays on this server and never travels to a peer (spec 2026-11-22).
  "changeLedgerEntries",
  "comparisonDevices",
  "comparisonPublications",
  "comparisonLinks",
  "comparisonAudits",
  "comparisonInvites",
  "comparisonCircles",
  "leaderboardConsentsOwned",
  "leaderboardConsentsViewed",
  "localConnectionsLow",
  "localConnectionsHigh",
  "leaderboardRemotes",
  "leaderboardInvites",
  "federationAdmissions",
  "leaderboardBoards",
  "devicePushes",
  "clientWriteRefs",
  // Unnamed positions awaiting a name (companion#90): a private inbox, never published.
  "placeCaptures",
  // A smart list's chain rule: the account's own setting, never published.
  "placeListBrandRules",
  // Per-day AI/weather limits are operational counters, not shared travel data.
  "travelPlanUsage",
  // A user's own vocabularies: the names of the lodging rating categories and of the place
  // categories they defined. Preferences, not travel records; a stay's rating VALUES are
  // classified as personal on LodgingStay (`ratings`) and travel without the names.
  "lodgingRatingCategories",
  "placeCategories",
  // Who may work on a plan (forgejo#404): access bookkeeping, never published to a friend.
  "travelPlanMembers",
  "twoFactorRecoveryCodes",
  "webauthnCredentials",
  // Last connectivity verdict per external service (forgejo#392): bookkeeping, not travel data.
  "externalServiceTests",
  // Reminder settings and the sent-ledger: notification bookkeeping, never shared travel data.
  "reminderPreferences",
  "reminderClaims",
  // Setup & readiness snoozes and note read marks: per-server bookkeeping, never travel data.
  "readinessItemStates",
  "readinessNoteAcks",
  // The ledger of account archives restored here (idempotency marker per archive id): per-server
  // import bookkeeping, never shared travel data.
  "accountArchiveImports",
  // Contradiction cards between a remembered and a recorded entry: the member's own view of their
  // data (plan 2026-11-22-remembered-facts), derived per account, never shared with a friend.
  "provenanceNotices",
  // AIS positions of the member's own journeys in progress (2026-11-22): server bookkeeping per
  // account, never shared — a shared cruise's copies receive its AIS recording as a cruise track.
  "vesselPositionFixes",
  // A member's own drawn sea line per port pair (feat/ferry-route-pair): their drawing aid,
  // derived and re-drawn per account, never published to a friend.
  "ferryPairRoutes",
  "settings",
  "analyticsEvents",
  "createdInvitations",
  "usedInvitations",
  "trainingData",
  "parserTemplates",
  "pendingFlightUpdates",
  "pendingUpdateStats",
  "parseLogs",
  "apiTokens",
  "pairingCodes",
  "publicShareLinks",
  "visitPhotoRefusals",
  // Photo links of flights, stays, journeys, rentals, cruise stops and stations (this slice):
  // the owner's own library pointers, never part of a comparison or a federation publication.
  "entryPhotoLinks",
  // The photo pass's durable work marker: bookkeeping, never travel data.
  "entryPhotoDirty",
  "importBatches",
  "linkedAsCompanion",
  // Local link proposals (feat/share-bulk-link): sharing bookkeeping between two accounts.
  "linkProposalsMade",
  "linkProposalsReceived",
  "shareConsentsAsked",
  "shareConsentsGiven",
  // Federated trip sharing (spec 2026-10-20 F-S4b): pairings and single-use codes.
  "remoteShareAccounts",
  "tripShareInvites",
  // F-S4e: a member's yes or no to a person on another server on a shared trip.
  "tripShareRosterConsents",
  // Catch-up (2026-10-21): changes held back from a person until their roster yes.
  "tripShareWithheld",
  "shareGroupsCreated",
  "shareNotices",
  "shareNoticesActed",
  // rc.52: other members' changes held for this person's confirmation.
  "sharePendingItems",
  // rc.53: per-person switches for sharing places and documents.
  "shareTypePrefs",
  "shareTypePrefsAbout",
  // 2026-12-04: business visits held back from a share group for their author's answer.
  "shareBusinessHolds",
  "tripSuggestionAnswers",
  "dataQualityFlags",
  "dawarichStayScan",
  "dawarichSweepState",
  // Derived document-link proposals and their pass bookkeeping: account-local,
  // re-created by the next pass, never part of a comparison or a federation publication.
  "documentLinkSuggestions",
  "documentLinkPass",
  "passwordResetRequest",
  // The calendar subscription's token hash (forgejo#310): a credential.
  "calendarFeed",
  // The user's verdicts on passport countries (forgejo#308). Their effect leaves
  // with the passport snapshot, which is built through `loadPassport`; the
  // free-text note behind each verdict is private and does not travel.
  "countryOverrides",
  // The positions the Companion recorded during a trip (forgejo#316): private
  // to their owner, never part of a comparison or a federation publication.
  "tripRecordingBatches",
  // The jitter re-measure job's bookkeeping (forgejo#319): outcomes, retry
  // times and the measurement a re-measure replaced. Server housekeeping.
  "trackJitterRemeasures",
  // Where a merged-away trip went (forgejo#316): server bookkeeping for the
  // Companion's uploads, not travel data.
  "mergedTripRedirects",
  // Mail intake (forgejo#303/#313): mailbox connections, the forwarding
  // address, allowed senders and the pickup queue. Configuration and
  // transient intake state; an imported mail travels as its Document.
  "mailIntakeAddress",
  "mailIntakeSources",
  "mailIntakeSenders",
  "mailIntakeRules",
  "mailImportRuns",
  "mailImportResults",
  "mailIntakeMessages",
  "mailIntakeScans",
  "mailIntakeCandidates",
  // TravTrack, the own location history (TravTrack plan, phase 2): private to its
  // owner like the trip recording — never part of a comparison or a federation
  // publication. A shared trip carries at most the owner's route snapshot (T7).
  "travTrackPoints",
  "travTrackPointLinks",
  "travTrackUploads",
  "travTrackDeletedRanges",
  "travTrackDeletedPoints",
  "travTrackPrivacyZones",
  "travTrackZoneTombstones",
  "travTrackGaps",
  "travTrackLegModes",
  "travTrackStopPlaces",
  "travTrackStopDismissals",
  "travTrackFixedPlaces",
  "travTrackPlaceSettings",
  // The phone's diagnostics log (spec 2026-10-29): owner only, never published.
  "travTrackDiagnosticEvents",
  "travTrackDiagnosticUploads",
  "travTrackShareSnapshots",
  // TravTrack's derived findings and their machinery (TravTrack plan, phase 3,
  // E1): location suggestions carry server-keyed point digests and are
  // re-derived from the owner's private history; the rest is derivation and
  // import bookkeeping, and ingest tokens are credentials. None of it travels.
  "locationSuggestions",
  "travTrackDirtyDays",
  "travTrackDerivationState",
  "travTrackImports",
  "travTrackIngestTokens",
  // TravTrack phase 4 (plan L1, L3, L6): the explored map's cells and zone
  // raster, the monthly values and the Dawarich copy's progress — projections
  // of the private history and import bookkeeping. Never part of a comparison
  // or a federation publication (review focus 26–30).
  "travTrackExploredCells",
  "travTrackExploredFineCells",
  "travTrackZoneCells",
  "travTrackMonthValues",
  "travTrackYearSummaries",
  // Time at places (spec 2026-11-29): projections of the private history; never published.
  "timeAtPlaceSessions",
  "timeAtPlaceDays",
  "timeAtPlaceState",
  "travTrackDaySources",
  // Smoothing choices and road-matched stretches of the private history (rc46 extras C).
  "travTrackCleanups",
  "travTrackDawarichImport",
  // The account's WebDAV export target (forgejo#321): a URL, a username and an
  // encrypted password. A credential, so it never travels.
  "webdavSync",
  // Calendar connections, their rules and the suggestion plugins (spec
  // 2026-11-23-plugins-and-calendar): credentials and their configuration.
  "calendarSources",
  "calendarRules",
  "suggestionPlugins",
  // A copy of a plugin's last maintenance answer: private bookkeeping of a credential.
  "pluginMaintenanceCaches",
  // The user's own travel purposes (spec 2026-11-22-private-business-purpose.md): private to the
  // owner; a shared entry carries neither the key nor the name.
  "customPurposes",
] as const;
