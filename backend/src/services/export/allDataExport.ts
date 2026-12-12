import { prisma } from "../../db";
import { buildTravTrackDataExport } from "../travtrack/accountExport";
import { withZoneCutRecordings } from "./zoneCutRecordings";
import { PUBLIC_STAY_SELECT, publicEvidence } from "../dawarich/stays/publicStay";
import { normalizeItems, projectFor, sameServerAccount } from "../packing/items";

/**
 * What `GET /admin/export/all-data` carries per user — kept here so the route
 * stays a route, and so a test can hold it against the schema: every list
 * relation on `User` is either selected below or named in
 * `EXPORT_EXCLUDED_USER_RELATIONS` with the reason it is left out. A new
 * user-owned table therefore cannot drop out of the export in silence, which
 * is how five domains were once missing from a file calling itself a backup.
 *
 * It is NOT the restore path (that is a pg_dump, see `services/backup/`). It is
 * a human-readable dump, so credential material stays out on purpose.
 *
 * Nothing in TravStats reads this file back — no import, no restore, no
 * Companion path (checked 2026-09-26). That matters for one renamed key: since
 * 2.7 the loyalty cards travel as `loyaltyMemberships` (owner, 2026-09-26);
 * exports written before carry the same rows as `lodgingMemberships`. The day a
 * reader is added it must accept both keys, preferring the new one, and prove
 * it with an old-shape fixture.
 */
export const USER_EXPORT_SELECT = {
  id: true,
  username: true,
  firstName: true,
  lastName: true,
  isAdmin: true,
  isActive: true,
  invitedBy: true,
  createdAt: true,
  birthdate: true,
  notificationEmail: true,
  notifyBefore24h: true,
  notifyBefore2h: true,
  // Deliberately excluded scalar columns: passwordHash, resetToken/changeToken
  // and their expiries, every twoFactor* column.

  // Travel data — the point of the export. Companion LINKS travel with their
  // record: the companions list alone says who, never on which journey.
  // A flight's phone recording travels with it: no provider can supply it again.
  flights: { include: { companionLinks: true, track: true } },
  cruises: { include: { stops: true, legs: true, tracks: true, companionLinks: true } },
  trips: {
    include: {
      stops: true,
      journalEntries: { include: { photos: true } },
      photos: true,
      companionLinks: true,
      // Which Immich albums a trip links, and in which mode. The album's
      // images live on the user's Immich; the link is what exists only here.
      immichAlbums: true,
      // The packing list the Companion used to keep on the phone only.
      packingList: { select: { items: true, rev: true, updatedAt: true } },
      // The saved plan and proposals are user content. Mutation receipts and
      // creation/replay keys are transport bookkeeping, not portable records.
      travelPlan: {
        select: {
          id: true,
          revision: true,
          state: true,
          createdAt: true,
          updatedAt: true,
          proposals: {
            select: {
              id: true,
              baseRevision: true,
              status: true,
              provider: true,
              model: true,
              content: true,
              expiresAt: true,
              createdAt: true,
            },
          },
        },
      },
    },
  },
  // The user's own verdicts on passport countries, with their notes (forgejo#308).
  countryOverrides: true,
  mailIntakeRules: true,
  // The mail intake's import runs and their per-mail results: the user's own outcome history.
  mailImportRuns: true,
  mailImportResults: true,
  // The positions the Companion recorded during trips (forgejo#316), raw, per
  // upload: the server is the record, and the phone may be gone.
  tripRecordingBatches: true,
  // Tours and roadtrips from the user's side, not the trip's: one with no
  // trip is reachable from nowhere else, stations and recordings with it. A
  // trip-borrowed station appears under both — twice is honest, missing is not.
  tourRoutes: {
    include: {
      stops: { orderBy: { routeOrderIdx: "asc" } },
      legs: true,
      tracks: true,
    },
  },
  // Ferry tickets, tolls, pitch fees, fuel (forgejo#140) from the user's side:
  // a standalone roadtrip's are reachable from no trip. Since 2.7 a leg's toll
  // is one of these (kind `toll`) and no longer a field of the leg above.
  tripExpenses: true,
  bookings: true,
  lodgings: { include: { photos: true, membershipLinks: true } },
  lodgingStays: true,
  // Loyalty cards across domains, with the status history — the key was
  // `lodgingMemberships` before 2.7 (see the module comment).
  loyaltyMemberships: { include: { chains: true } },
  // The user's own hotel chains (per-user since 2.7, `services/lodging/chainScope.ts`).
  // Catalogue chains (no owner) are re-seeded and stay out.
  lodgingChains: true,
  places: true,
  // The user's own place categories and stay-rating categories: a place or a
  // rating names them by id (`custom:<id>`), so the labels travel with the records.
  placeCategories: true,
  lodgingRatingCategories: true,
  // The user's own travel purposes: an entry names one by `purposeKey` (`custom:<id>`) beside its
  // kind, so the names travel with the records. Built-in keys are labelled by the catalogue.
  customPurposes: true,
  // The other OSM/Google references a place answers to after a merge
  // (forgejo#232): without them a re-import of the export's source would
  // bring the merged duplicate back.
  placeExternalRefs: true,
  // Positions the Companion captured without a name (companion#90), open ones
  // included: the server is their only copy once the phone has uploaded them.
  placeCaptures: true,
  placeVisits: { include: { photos: true } },
  placeLists: { include: { entries: true } },
  // Smart lists: the chain rule of each list (which brands, dwell window, distance, auto-accept).
  placeListBrandRules: true,
  // Rail (spec 2026-09-25-rail-domain): the rides with their companion links,
  // frozen line included — it cannot be fetched again for a past day.
  railJourneys: { include: { companionLinks: true } },
  // Car rentals (spec 2026-10-01-rental-domain-design): the contracts with
  // their companion links — km and final amount included, which only an
  // invoice could supply again.
  rentalBookings: { include: { companionLinks: true } },
  // Bus rides (spec 2026-10-07-bus-domain-design): the rides with their
  // companion links — the terminals' frozen names and zones included.
  busJourneys: { include: { companionLinks: true } },
  ferryJourneys: { include: { companionLinks: true } },
  // Sea lines the account drew once for a port pair (feat/ferry-route-pair): hand-drawn work.
  ferryPairRoutes: true,
  // AIS positions recorded during a crossing or cruise (2026-11-22): recorded data,
  // and for a ferry the server's only copy of the track.
  vesselPositionFixes: true,
  companions: true,
  // Trip sharing (design 2026-10-09): the consents this account asked for and
  // gave, the groups it started and the notices addressed to it.
  shareConsentsAsked: true,
  shareConsentsGiven: true,
  shareGroupsCreated: true,
  shareNotices: true,
  // Local link proposals (feat/share-bulk-link): what the account offered and what it was
  // offered. A made proposal leaves out `linkedTripId` — the other account's trip, which the
  // proposal flow never shows the proposer.
  linkProposalsMade: {
    select: {
      id: true,
      proposerId: true,
      recipientId: true,
      tripId: true,
      status: true,
      createdAt: true,
      decidedAt: true,
    },
  },
  linkProposalsReceived: true,
  // Public share links (forgejo#281): what is shared, with what, until when —
  // never the token hash. The token itself is stored nowhere.
  publicShareLinks: {
    select: {
      id: true,
      kind: true,
      flightId: true,
      tripId: true,
      year: true,
      fields: true,
      expiresAt: true,
      effectiveExpiresAt: true,
      viewCount: true,
      lastViewedAt: true,
      createdAt: true,
    },
  },
  // Kept originals (forgejo#116): the rows — what each is, where it is filed,
  // what its parse read. The bytes stay out, as a photo's do.
  // Its links travel with it (document-links D3): a document is evidence for
  // several entries, and the old owner columns on the row name only the primary.
  // The links hold the entry ids of this same export, so a reader restores
  // entities and documents first and the links last.
  documents: { include: { links: true } },
  // Standalone notes (forgejo#137): the text, the moment and its zone, where it
  // was written. The photo's bytes stay out, as every photo's do.
  notes: true,
  // The receipt files' rows (the files are in the pg_dump backup's archive).
  receiptUploads: true,
  // Which import each record came from — the provenance an undo reads.
  importBatches: true,
  // The user's own parser templates: work nobody can rebuild from the rows.
  parserTemplates: true,
  // Measured presence (location history reduced to country-days) and the
  // journeys the photo inbox proposed from it: evidence the passport reads.
  countryDays: true,
  // The dated home zone and the day-rule spans (ADR 0004): decisions nobody can re-derive.
  homeZoneSpans: true,
  dayRuleSpans: true,
  photoJourneys: true,
  // Includes review decisions and edited evidence, not just regenerable
  // suggestions. Named columns only: the evidence key and the claim stay
  // server-side, and the evidence leaves through `withPublicStays`.
  dawarichStays: { select: PUBLIC_STAY_SELECT },
  // The answers to trip suggestions: without them a restored account would be
  // asked again every question it already dismissed. The suggestions
  // themselves are derived and never stored.
  tripSuggestionAnswers: true,
  // Which reminders the user switched on or off, and how far ahead: a
  // restored account would otherwise go back to the defaults.
  reminderPreferences: true,
  // Visit photo suggestions the user refused ("Nicht diese", forgejo#132
  // item 13): the same reason — a restored account must not be offered them again.
  visitPhotoRefusals: true,
  // Library photos linked to flights, stays, journeys, rentals, cruise stops and stations, and
  // the refusals among them (`refused`): a restored account keeps what it linked and what it
  // removed, so no pass brings a removed photo back.
  entryPhotoLinks: true,
  userAchievements: { include: { achievement: true } },
  // Field-by-field: the stored API keys are not part of a data export.
  settings: {
    select: {
      enabledDomains: true,
      baseCurrency: true,
      data: true,
      appPrefs: true,
      appExtras: true,
      autoCreateTrips: true,
      homeCountry: true,
      // Personal facts the Companion used to keep on the phone only.
      homePlace: true,
      passportExpiry: true,
      preferredVisionParser: true,
      preferredTextParser: true,
      immichDefaultMode: true,
      autoUpdateEnabled: true,
      autoUpdateRequireApproval: true,
      historicalEnrichmentEnabled: true,
      createdAt: true,
      updatedAt: true,
    },
  },
} as const;

/** Every `User` list relation the export leaves out, and why. */
export const EXPORT_EXCLUDED_USER_RELATIONS: Record<string, string> = {
  calendarSources:
    "calendar connections: an ICS secret address or a CalDAV password, credentials that never travel (spec 2026-11-23-plugins-and-calendar)",
  calendarRules:
    "they name calendar sources, which do not travel; a rule without its source means nothing",
  suggestionPlugins:
    "suggestion plugin endpoints with their HMAC secrets: credentials that never travel; their answers live in the stay findings, which are exported",
  changeLedgerEntries:
    "the change history of the entries (spec 2026-11-22-change-history); it travels in the account archive, this export carries the records as they are now",
  zoneCompletionRuns:
    "zone-completion dry runs: a before-image of this server's rows bound to its tzdata and a confirm token; the records themselves are exported",
  entryPhotoDirty: "the photo pass's work marker; a restored account is covered by the full pass",
  readinessInvitationSeen:
    "a scalar list the guard's schema scan reads as a relation: which setup notes the invitation card already showed; per-server bookkeeping, a restored account is shown them again",
  readinessItemStates:
    "snoozes and opt-outs of setup checks, tied to this server's check revisions; a restored account re-evaluates",
  readinessNoteAcks:
    "read marks of this server's update notes; a restored account sees the notes for its own versions again",
  provenanceNotices:
    "derived contradiction cards between a remembered and a recorded entry; the entries themselves are exported (provenance, rememberedOn, rememberedNote) and the next pass re-derives the cards (a dismissed one may be raised once more; the account ZIP archive carries them)",
  documentLinkSuggestions:
    "derived proposals for filing a document; the document links themselves are exported, and the next link pass re-derives the suggestions (a rejected one may be offered once more)",
  comparisonDevices: "public device identities, re-enrol after restore",
  localConnectionsLow:
    "friendships with other accounts on this server: the other side is not this user's data and ids are re-keyed on restore; friends re-confirm",
  localConnectionsHigh: "the same table seen from the other side of the pair",
  mergedTripRedirects:
    "routing aid that tells an in-flight phone upload which trip a merged one went into; a restore re-keys trips, so the old ids lead nowhere",
  comparisonPublications: "recipient-bound ciphertext, never portable travel records",
  comparisonCircles: "private group audiences, re-established after restore",
  leaderboardConsentsOwned: "leaderboard permissions, re-given after restore",
  leaderboardConsentsViewed: "other accounts' leaderboard permissions naming this user",
  leaderboardRemotes: "friendships with accounts on other servers, bound to server keys",
  leaderboardInvites: "single-use credentials",
  federationAdmissions:
    "server-trust requests decided by an admin, carrying an encrypted invitation",
  remoteShareAccounts:
    "trip-sharing pairings with people on other servers, bound to server keys; re-made by a new invitation",
  tripShareInvites: "single-use credentials",
  mailIntakeSources: "mailbox connections carrying an encrypted password; re-entered after restore",
  mailIntakeSenders:
    "the allowed-sender list of the forwarding address, mailbox configuration rather than travel records",
  mailIntakeScans: "progress of a mailbox scan, bound to a mailbox connection that is not exported",
  mailIntakeCandidates:
    "mails a mailbox scan found for review, transient intake state of a connection that is not exported",
  mailIntakeMessages:
    "the pickup queue of fetched mails; each original is exported as its Document, the proposal itself is transient",
  externalServiceTests:
    "last connection-test verdicts of this instance's services; re-measured by the next test",
  reminderClaims:
    "delivery bookkeeping (which reminder already went out); a restored account re-derives it from its entries",
  tripShareRosterConsents:
    "answers to people on other servers on a shared trip, bound to that group; asked again on the next share",
  sharePendingItems:
    "other members' changes to a shared trip held for this account's confirmation, bound to that group; the entries themselves are exported",
  shareTypePrefs:
    "per-person switches for sharing places and documents, each naming another account or server; set again on the next share",
  shareBusinessHolds:
    "business visits held back from a shared trip's group or kept private there, bound to that group; the visits themselves are exported",
  shareTypePrefsAbout:
    "another account's sharing switches about this person; theirs, not this account's",
  tripShareWithheld:
    "changes a shared trip's home sent that were held back pending a consent, bound to that group; caught up by the next resync",
  leaderboardBoards: "private leaderboard groups of consented people",
  comparisonLinks: "private recipient permissions, not portable travel records",
  comparisonInvites: "single-use credentials",
  comparisonAudits:
    "access log of comparison grants and reads, bound to links that are not exported",
  twoFactorRecoveryCodes: "credential material",
  webauthnCredentials: "credential material",
  apiTokens: "credential material",
  pairingCodes: "credential material",
  devicePushes:
    "credential material: a phone's push token and sealing key, bound to an API token that is not exported either",
  createdInvitations: "instance administration, carries invitation tokens",
  usedInvitations: "instance administration, carries invitation tokens",
  analyticsEvents: "anonymous usage telemetry, not the user's travel data",
  trackJitterRemeasures:
    "the jitter re-measure job's bookkeeping (forgejo#319); the tracks themselves are exported",
  // TravTrack, the own location history (beta, TravTrack plan). Not read through
  // USER_EXPORT_SELECT: an account can hold a million points. The `travtrack`
  // section beside each user record carries them, read in pages
  // (`services/travtrack/accountExport.ts`, plan T7).
  travTrackPoints: "TravTrack history (beta): the paged `travtrack` section, accountExport.ts",
  travTrackPointLinks: "TravTrack history (beta): carried with their points in `travtrack`",
  travTrackDeletedRanges: "TravTrack history (beta): the `travtrack` section, accountExport.ts",
  travTrackDeletedPoints:
    "TravTrack history (beta): the `travtrack` section (second only, no position), accountExport.ts",
  travTrackPrivacyZones: "TravTrack history (beta): the `travtrack` section, accountExport.ts",
  travTrackGaps: "TravTrack history (beta): the `travtrack` section, accountExport.ts",
  travTrackLegModes:
    "TravTrack history (beta): the `travtrack` section (`legModes`), accountExport.ts",
  travTrackStopPlaces:
    "TravTrack history (beta): the `travtrack` section (`stopPlaces`), accountExport.ts",
  travTrackStopDismissals:
    "TravTrack history (beta): the `travtrack` section (`stopDismissals`), accountExport.ts",
  travTrackFixedPlaces:
    "TravTrack history (beta): the `travtrack` section (`fixedPlaces`), accountExport.ts",
  travTrackPlaceSettings:
    "TravTrack history (beta): the `travtrack` section (`placeSettings`), accountExport.ts",
  travTrackZoneTombstones:
    "TravTrack history (beta): former privacy-zone circles, the `travtrack` section",
  travTrackUploads:
    "transport bookkeeping: upload receipts that answer a retry, pruned after 30 days",
  travTrackShareSnapshots:
    "selected from the points on the owner's request, then only narrowed; recipient-facing only",
  // TravTrack phase 3 (plan E1). A suggestion is derived from the history and
  // carries server-keyed point digests, which never leave the server; it is
  // derived again after a restore. The rest is bookkeeping and credentials.
  locationSuggestions:
    "derived from the TravTrack history and carrying server-keyed point digests; derived again after restore",
  travTrackDirtyDays: "derivation bookkeeping: days waiting to be re-derived",
  // TravTrack phase 4 (plan L1, L3): projections of the history, rebuilt from
  // the restored points by the projection scheduler.
  travTrackExploredFineCells:
    "projection of the TravTrack history: fine explored cells, re-derived",
  travTrackExploredCells:
    "projection of the TravTrack history: the explored map's cells, re-derived",
  travTrackZoneCells: "projection of the privacy zones: the explored map's zone raster, rebuilt",
  travTrackMonthValues: "projection of the TravTrack history: monthly values, re-derived",
  travTrackYearSummaries: "projection of the TravTrack history: yearly summaries, re-derived",
  // Time at places (spec 2026-11-29): sessions and day totals derived from the history.
  timeAtPlaceSessions: "projection of the TravTrack history: dwell sessions, re-derived",
  timeAtPlaceDays: "projection of the TravTrack history: time-at-places day totals, re-derived",
  timeAtPlaceState: "derivation bookkeeping: the time-at-places rule version and input fingerprint",
  pluginMaintenanceCaches: "a copy of a suggestion plugin's last answer, refreshed from the plugin",
  travTrackCleanups:
    "TravTrack cleanup choices (smoothing on/off) and road-matched stretches: drawing aids over the raw points, which the `travtrack` section carries in full; not exported on their own yet",
  travTrackDaySources:
    "TravTrack history (beta): the owner's per-day source and outlier choices in the `travtrack` section (`daySourceChoices`), accountExport.ts; the rest of the row is re-derived",
  travTrackImports: "import job bookkeeping: status and per-run reports of a file import",
  travTrackIngestTokens: "credential material",
  travTrackDiagnosticEvents:
    "TravTrack diagnostics log: a 14-day diagnostic with its own export (spec 2026-10-29)",
  travTrackDiagnosticUploads: "receipts of the diagnostics log's uploads",
  trainingData: "parser training corpus of raw source text, operational",
  parseLogs: "parser training log, operational",
  travelPlanUsage: "operational daily AI/weather quota counters, not travel-plan content",
  travelPlanMembers:
    "who may work on a plan (co-planners and guests, forgejo#404): access bookkeeping of the host, not the member's own data",
  pendingFlightUpdates: "transient queue of suggested flight changes",
  clientWriteRefs:
    "transport bookkeeping: the outbox's idempotency keys (forgejo#283), pruned after 90 days",
  dataQualityFlags: "derived by the data-quality sweep, recomputed from the rows",
  linkedAsCompanion:
    "other accounts' companion rows that name this user — their data, not this user's",
  accountArchiveImports:
    "this server's record of the account archives it imported (forgejo#433), bound to the server",
  shareNoticesActed:
    "notices addressed to other accounts about what this user did — their inbox, not this user's",
};

/**
 * Catalogue rows a user added. They belong to no user but exist nowhere else:
 * every seeded catalogue is re-seeded from its vendored file, these are not —
 * and a cruise stop or a flight may point at one.
 */
export async function loadUserAddedCatalogue(): Promise<{
  userAddedRailStations: unknown[];
  userAddedAirports: unknown[];
  userAddedAirlines: unknown[];
  userAddedAircraft: unknown[];
  userAddedShips: unknown[];
  userAddedPorts: unknown[];
  userAddedLodgingChains: unknown[];
}> {
  const where = { isUserAdded: true };
  const [railStations, airports, airlines, aircraft, ships, ports, lodgingChains] =
    await Promise.all([
      prisma.railStation.findMany({ where, orderBy: { id: "asc" } }),
      prisma.airport.findMany({ where }),
      prisma.airline.findMany({ where }),
      prisma.aircraft.findMany({ where }),
      prisma.ship.findMany({ where }),
      prisma.port.findMany({ where }),
      // An owned chain travels with its user (`lodgingChains` above); only an
      // owner-less user-added row would be lost otherwise.
      prisma.lodgingChain.findMany({ where: { ...where, userId: null } }),
    ]);
  return {
    userAddedRailStations: railStations,
    userAddedAirports: airports,
    userAddedAirlines: airlines,
    userAddedAircraft: aircraft,
    userAddedShips: ships,
    userAddedPorts: ports,
    userAddedLodgingChains: lodgingChains,
  };
}

/**
 * A user record read with `USER_EXPORT_SELECT`, its stays' evidence without
 * the server-only point digests. Every path that writes the export out — the
 * admin download and the per-account export the WebDAV sync uploads — passes
 * its records through here.
 */
export function withPublicStays<T extends { dawarichStays: Array<{ evidence: unknown }> }>(
  user: T
): T {
  return {
    ...ownPackingOnly(user),
    dawarichStays: user.dawarichStays.map((s) => ({ ...s, evidence: publicEvidence(s.evidence) })),
  };
}

/**
 * A trip's list also holds what plan members keep for themselves (forgejo#398):
 * the export carries the shared items and the account's own personal ones only,
 * in the stored (rich) shape.
 */
function ownPackingOnly<T>(user: T): T {
  const record = user as unknown as {
    id?: string;
    trips?: Array<{
      packingList?: { items: unknown } | null;
      travelPlan?: { state?: unknown } | null;
    }>;
  };
  if (!record.id || !Array.isArray(record.trips)) return user;
  const viewer = { principal: sameServerAccount(record.id), isTripOwner: true };
  return {
    ...user,
    trips: record.trips.map((trip) => {
      const withList = trip.packingList
        ? {
            ...trip,
            packingList: {
              ...trip.packingList,
              items: projectFor(normalizeItems(trip.packingList.items), viewer),
            },
          }
        : trip;
      return withoutPlanPacking(withList);
    }),
  };
}

/**
 * `travelPlan.state.packing` is read-only history since the single store: it was written while
 * the plan still kept its own list, so it can hold what co-planners packed for themselves, and
 * the account's own share is already exported as the trip's `packingList`.
 */
function withoutPlanPacking<T extends { travelPlan?: { state?: unknown } | null }>(trip: T): T {
  const state = trip.travelPlan?.state;
  if (!trip.travelPlan || !state || typeof state !== "object" || !("packing" in state)) return trip;
  const { packing: _legacy, ...rest } = state as Record<string, unknown>;
  return { ...trip, travelPlan: { ...trip.travelPlan, state: rest } };
}

/**
 * One account's share of the export above — what a per-account WebDAV sync
 * uploads (forgejo#321). The same selection, so a table added to the export
 * reaches the sync with it; photo and document bytes stay out, as they do in
 * the admin export.
 */
export async function buildAccountExport(
  userId: string,
  instanceName: string
): Promise<Record<string, unknown> | null> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: USER_EXPORT_SELECT });
  if (!user) return null;
  return {
    format: "travstats-account-export/1",
    exportedAt: new Date().toISOString(),
    instanceName,
    user: await withZoneCutRecordings(userId, withPublicStays(user)),
    travtrack: await buildTravTrackDataExport(userId),
  };
}
