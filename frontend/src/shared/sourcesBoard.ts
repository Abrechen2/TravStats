/**
 * The "Quellen & Automatik" board as data (spec 2026-12-04-sources-and-automation.md,
 * option A): its cards, their columns, the settings address each card links to, the
 * stable reason codes a card's sentence is built from, and the dependency table the
 * arrows between the columns are drawn from.
 *
 * The server owns the states (`GET /api/v1/sources/overview`, `services/sources/*`),
 * the web owns the copy and the drawing. It sits in `shared/` and imports nothing, so
 * both sides read the very same list: mirror it byte-identically to
 * `frontend/src/shared/sourcesBoard.ts` (pattern: `readinessCatalogue.ts`); the
 * frontend's `sourcesBoard.mirror.test.ts` holds that, and that every address resolves
 * and every reason has DE and EN copy.
 */

export type SourceColumnId = "sources" | "rules" | "outcomes";
export const SOURCE_COLUMNS: readonly SourceColumnId[] = ["sources", "rules", "outcomes"];

export const SOURCE_CARD_IDS = [
  "calendar",
  "mail",
  "plugins",
  "travtrack",
  "photos",
  "chains",
  "calendarRules",
  "purposes",
  "pluginEvidence",
  "mailClasses",
  "tripSuggestions",
  "placeVisits",
  "documents",
  "journeys",
] as const;
export type SourceCardId = (typeof SOURCE_CARD_IDS)[number];

/** Which column a card stands in; the board reads them in `SOURCE_CARD_IDS` order. */
export const SOURCE_CARD_COLUMN: Readonly<Record<SourceCardId, SourceColumnId>> = {
  calendar: "sources",
  mail: "sources",
  plugins: "sources",
  travtrack: "sources",
  photos: "sources",
  chains: "sources",
  calendarRules: "rules",
  purposes: "rules",
  pluginEvidence: "rules",
  mailClasses: "rules",
  tripSuggestions: "outcomes",
  placeVisits: "outcomes",
  documents: "outcomes",
  journeys: "outcomes",
};

/**
 * `demo`: the shared demo account cannot use it (its credentials would be every
 * visitor's), so the card says so instead of "unknown".
 */
export type SourceCardState = "ready" | "idle" | "error" | "unknown" | "info" | "demo";

/** Where each card's setting lives (addresses `resolveAddress` accepts). */
export const SOURCE_FIX = {
  calendar: "/settings/quellen#ttCalendar",
  plugins: "/settings/quellen#ttPlugins",
  mail: "/settings/daten#daten-einlesen",
  travtrack: "/settings/tt-aufz",
  travtrackOffer: "/settings/tt-bereit",
  photos: "/settings/dienstek?service=immich",
  services: "/settings/dienste",
  chains: "/places",
  purposes: "/settings/reisen#suggestions",
  tripSuggestions: "/settings/reisen#suggestions",
  placeVisits: "/settings/tt-erk#ttDetect",
  journeys: "/settings/reisen?match=jfrag",
} as const;

/**
 * The stable codes of a card's sentence. `ready.*` / `info.*` describe an active
 * card; every other code is the card's `idleReason`. The web reads `sources:<code>`,
 * except for the four that carry another catalogue's key in their values:
 * `error.calendar` (`kind`, `code`), `error.mail` (`kind`), `error.plugins`
 * (`outcome`) and `reason.check` (`checkId`, `count`).
 */
export const SOURCE_REASON_CODES = [
  "ready.calendar",
  "ready.calendarGeocodeUnconfirmed",
  "ready.mailbox",
  "ready.mailForwarding",
  "ready.plugins",
  "ready.travtrack",
  "ready.photos",
  "ready.chains",
  "ready.rules",
  "ready.rulesBusiness",
  "ready.pluginEvidence",
  "ready.mailClasses",
  "ready.tripSuggestions",
  "ready.placeVisits",
  "ready.documents",
  "ready.journeys",
  "info.chains",
  "info.purposes",
  "reason.unreadable",
  "reason.demo",
  "reason.internetOff",
  "reason.serviceOff",
  "reason.paused",
  "reason.switchedOff",
  "reason.calendar.none",
  "reason.mail.admin",
  "reason.mail.forbidden",
  "reason.mail.off",
  "reason.mail.none",
  "reason.plugins.none",
  "reason.travtrack.notOffered",
  "reason.photos.none",
  "reason.photos.notAvailable",
  "reason.needsCalendar",
  "reason.rules.none",
  "reason.needsPlugin",
  "reason.needsMail",
  "reason.trips.noPurpose",
  "reason.trips.noEvidence",
  "reason.needsLocation",
  "reason.needsMailbox",
  "reason.documents.noAuthserv",
  "reason.needsTravtrack",
  "reason.check",
  "error.calendar",
  "error.mail",
  "error.plugins",
  "error.photos",
  "error.tripsCalendar",
] as const;
export type SourceReasonCode = (typeof SOURCE_REASON_CODES)[number];

/** The codes whose copy lives in another catalogue (see `SOURCE_REASON_CODES`). */
export const FOREIGN_REASON_CODES: readonly SourceReasonCode[] = [
  "error.calendar",
  "error.mail",
  "error.plugins",
  "reason.check",
];

/** The cards the shared demo account cannot use: they connect its own credentials. */
export const DEMO_UNAVAILABLE_CARDS: readonly SourceCardId[] = [
  "calendar",
  "mail",
  "plugins",
  "photos",
  "calendarRules",
  "pluginEvidence",
  "mailClasses",
  "documents",
];

export interface SourceEdge {
  readonly from: SourceCardId;
  readonly to: SourceCardId;
}

/**
 * The arrows: what feeds what. An arrow is lit when both its ends are active
 * (`ready` or `info`). Every arrow points to a later column.
 */
export const SOURCE_EDGES: readonly SourceEdge[] = [
  { from: "calendar", to: "calendarRules" },
  { from: "plugins", to: "pluginEvidence" },
  { from: "mail", to: "mailClasses" },
  { from: "travtrack", to: "placeVisits" },
  { from: "travtrack", to: "journeys" },
  { from: "photos", to: "placeVisits" },
  { from: "chains", to: "placeVisits" },
  { from: "calendarRules", to: "tripSuggestions" },
  { from: "purposes", to: "tripSuggestions" },
  { from: "pluginEvidence", to: "tripSuggestions" },
  { from: "mailClasses", to: "documents" },
];

/** The wiki section the cards link to; one page per topic, an anchor only where it is a known heading. */
export const WIKI_SECTION_URL = "https://travstats.de/docs/sources-and-automation/";
export const WIKI_PAGES = ["concepts", "sources", "recipes", "troubleshooting"] as const;
export type WikiPage = (typeof WIKI_PAGES)[number];

/**
 * Per card: the wiki page and the Starlight anchor of the heading that explains it
 * (headings of `sources-and-automation/*.md` in TravStatsWeb-docs). `null` links the page only.
 */
export const SOURCE_WIKI: Readonly<
  Record<SourceCardId, { page: WikiPage; anchor: string | null }>
> = {
  calendar: { page: "sources", anchor: "calendar" },
  mail: { page: "sources", anchor: "mail" },
  plugins: { page: "sources", anchor: "plugins-external-suggestion-sources" },
  travtrack: { page: "sources", anchor: "travtrack-location" },
  photos: { page: "sources", anchor: "photos" },
  chains: { page: "sources", anchor: "chains" },
  calendarRules: { page: "recipes", anchor: "business-trips-from-the-calendar" },
  purposes: { page: "concepts", anchor: "purposes" },
  pluginEvidence: { page: "recipes", anchor: "customer-visits-via-a-plugin" },
  mailClasses: { page: "sources", anchor: "mail" },
  tripSuggestions: { page: "troubleshooting", anchor: "why-is-there-no-suggestion" },
  placeVisits: { page: "concepts", anchor: "trip-or-day-visit" },
  documents: { page: "troubleshooting", anchor: "the-mail-was-not-attached" },
  journeys: { page: "concepts", anchor: null },
};

/** The wiki address a card's info link opens. */
export function sourceWikiUrl(id: SourceCardId): string {
  const { page, anchor } = SOURCE_WIKI[id];
  return `${WIKI_SECTION_URL}${page}/${anchor ? `#${anchor}` : ""}`;
}
