import { ACCOUNT_CARDS, SERVICE_CARDS } from "../../../components/Services/serviceCards";
import { MAP_PANEL_PARAM, MAP_PANEL_ROUTES } from "../../../lib/mapRoutes";
import { normalizeSectionId } from "../../../lib/sectionAliases";
import type { DomainKey } from "../../../shared/domains";
import { ADMIN_PAGES, adminPageOfTab, findAdminPage } from "../../Admin/adminSections";
import { REMOVED_PAGES, SECTION_ALIASES } from "../settingsModel";
import { SETTINGS_REGISTRY } from "../registry";
import { lookup, pageOfSection } from "../surface";
import {
  DEFAULT_AREA_PAGE,
  FIRST_VISIT_PAGE,
  findAreaPage,
  validAnchors,
  type AreaPageId,
} from "./areaModel";

/**
 * Every settings and admin address ever written, resolved to where it lives in
 * the one settings area (design `Einstellungen-Konzept.md` §6).
 *
 * `/settings/<page>?<query>#<section>` is canonical. Older links carried the
 * section as `?section=` or `?tab=`, and admin lived under `/admin/...`; all of
 * them still arrive, from bookmarks, issue bodies and changelogs, and each must
 * land where it meant. One pure function answers, so a test can walk the whole
 * table; the page only compares its answer with the address it was opened at.
 */

/** Pages only an admin opens. */
const ADMIN_AREA_PAGES: ReadonlySet<string> = new Set(
  SETTINGS_REGISTRY.filter((p) => p.audience === "admin").map((p) => p.id)
);

/** Where an admin-only address sends an account that is not an admin. */
const OWN_FALLBACK: Readonly<Record<string, AreaPageId>> = { sicherungen: "daten" };

export interface AddressInput {
  /** `/settings`, `/settings/<page>`, `/admin` or `/admin/<page>`. */
  pathname: string;
  /** With its leading `?`, or empty. */
  search: string;
  /** With its leading `#`, or empty. */
  hash: string;
  isAdmin: boolean;
  isDomainOn: (domain: DomainKey) => boolean;
  /** The page the account was last on, if it kept one. */
  lastPage: string | null;
}

export interface ResolvedAddress {
  /** `path?query#hash`, the canonical form of the address. */
  to: string;
  /** An admin-only address was opened by an account without the permission. */
  adminOnly: boolean;
}

interface Target {
  /** An address outside the area (the map panel, the flights table). */
  external?: string;
  page?: string;
  section?: string;
  match?: string;
  service?: string;
  expert?: boolean;
}

/**
 * The old admin sections that were cards of the service catalogue, and where
 * their content is since settings v3 S5: the cards that got a page of their own,
 * or the catalogue's server page for the rest.
 */
const SERVICE_TARGETS: Readonly<Record<string, Target>> = {
  usageStats: { page: "datenschutz", section: "stats" },
  federation: { page: "funktionen", section: "sharing", match: "fedon" },
  push: { page: "datenschutz", section: "push" },
  templateRepo: { page: "eigene", match: "tplrepo" },
  smtp: { page: "email" },
  webdav: { page: "dienste", service: "webdav" },
};

/** The catalogue cards that moved to a page of their own, by card id: `?service=` names them. */
const MOVED_CARD_TARGETS: Readonly<Record<string, Target>> = {
  smtp: { page: "email" },
  push: { page: "datenschutz", section: "push" },
  usageStats: { page: "datenschutz", section: "stats" },
  federation: { page: "funktionen", section: "sharing", match: "fedon" },
  geocoder: { page: "eigene", match: "photon" },
  selfHostedRouting: { page: "eigene", match: "osrm" },
  updatesTemplates: { page: "eigene", match: "tplrepo" },
  fx: { page: "eigene", match: "fxsrc" },
};

/** The two pages of the service catalogue: the account's half and the server's. */
const SERVICE_PAGES: ReadonlySet<string> = new Set(["dienstek", "dienste"]);
const ACCOUNT_CARD_IDS: ReadonlySet<string> = new Set(ACCOUNT_CARDS.map((c) => c.id));
/** Every id an old services link may carry as its hash (`/settings/services#geocoder`). */
const CARD_HASH_IDS: ReadonlySet<string> = new Set([
  ...SERVICE_CARDS.map((c) => c.id),
  ...Object.keys(MOVED_CARD_TARGETS),
]);

/** Old admin section -> its place (§6.1). A page address without a hash drops it. */
const ADMIN_TARGETS: Readonly<Record<string, Target>> = {
  instance: { page: "allgemein", section: "general" },
  travTrack: { page: "tt-bereit", section: "ttoffer", match: "ttoffer" },
  travPlan: { page: "pl-bereit", section: "tpoffer", match: "tpoffer" },
  shareLinks: { page: "funktionen", section: "sharing", match: "linkserlaubt" },
  importMode: { page: "funktionen", section: "features", match: "importmodus" },
  about: { page: "ueber" },
  users: { page: "nutzer", section: "accounts" },
  invitations: { page: "nutzer", section: "invitations" },
  externalServices: { page: "dienste" },
  parsers: { page: "buchungen", section: "parsers" },
  backups: { page: "sicherungen" },
  timeModel: { page: "wartung", section: "timeModel" },
  logging: { page: "wartung", section: "logging" },
  system: { page: "wartung", section: "system" },
  airlinesMasterData: { page: "stamm", section: "airlinesMasterData", match: "md_airlines" },
  aircraftMasterData: { page: "stamm", section: "aircraftMasterData", match: "md_aircraft" },
  airportsMasterData: { page: "stamm", section: "airportsMasterData", match: "md_airports" },
  shipsMasterData: { page: "stamm", section: "shipsMasterData", match: "md_ships" },
  portsMasterData: { page: "stamm", section: "portsMasterData", match: "md_ports" },
  lodgingChainsMasterData: { page: "stamm", section: "chains", match: "md_chains" },
};

/**
 * The pages of the settings area before settings v3 (S1), and the pages their
 * content now lives on, the one the bare address lands on first. A bookmark of
 * `/settings/flight#autoupdate` looks for the section on these pages only, so a
 * section id two old pages shared (`features`) still finds its own.
 */
const OLD_PAGES: Readonly<Record<string, readonly AreaPageId[]>> = {
  account: ["profil", "reisearten", "telefone"],
  display: ["anzeige"],
  domains: ["reisearten", "pl-plan"],
  flight: ["fluege", "reisearten"],
  cruise: ["kreuzfahrten"],
  trips: ["reisen"],
  sharing: ["freunde", "funktionen"],
  notifications: ["erinnerungen"],
  travtrack: ["tt-aufz", "tt-erk", "tt-daten"],
  loyalty: ["treue"],
  data: ["daten"],
  services: ["dienstek"],
  server: [
    "allgemein",
    "adressen",
    "funktionen",
    "email",
    "buchungen",
    "datenschutz",
    "eigene",
    "tt-bereit",
    "pl-bereit",
  ],
  users: ["nutzer", "allgemein"],
  backups: ["sicherungen"],
  maintenance: ["wartung"],
  masterdata: ["stamm"],
  about: ["ueber"],
};

/** The page id TravTrack replaced; its addresses live on in bookmarks and changelogs. */
const OLD_LOCATION_PAGE = "location";

const GEOCODER_TARGET: Target = { page: "eigene", match: "photon" };

const first = (...values: Array<string | null | undefined>): string | null =>
  values.find((v) => v) ?? null;

function adminTarget(
  pageSeg: string | undefined,
  section: string | null,
  tab: string | null
): Target {
  const raw = normalizeSectionId(section);
  if (raw === "geocoder") return GEOCODER_TARGET;
  // The bare Administration address (§6.2) is the Server page, not its first card.
  if (!pageSeg && !raw && (!tab || tab === "general")) return { page: "allgemein" };
  const owner = raw ? pageOfSection(ADMIN_PAGES, raw) : undefined;
  const page =
    owner ??
    findAdminPage(pageSeg) ??
    (pageSeg ? undefined : findAdminPage(adminPageOfTab(tab))) ??
    findAdminPage("instance")!;
  // Without a hash, the page stands for its first section (`/admin/parsers`).
  const id = owner && raw ? raw : page.sections[0].id;
  const service = lookup(SERVICE_TARGETS, id);
  if (service) return service;
  return lookup(ADMIN_TARGETS, id) ?? { page: "allgemein", section: "general" };
}

/** Old personal sections whose place is not the first page that lists the id. */
function settingsSectionTarget(raw: string, input: AddressInput): Target | undefined {
  switch (raw) {
    case "display":
      return { page: "anzeige", section: "language" };
    case "mapAppearance":
      return { external: `/dashboard?${MAP_PANEL_PARAM}=${MAP_PANEL_ROUTES}` };
    case "dashboardAppearance":
      return { external: "/dashboard" };
    case "listAppearance":
      return { external: input.isDomainOn("flight") ? "/flights" : "/dashboard" };
    case "sharing":
      return { page: "freunde", section: "accounts" };
    case "comparisonConsent":
      return { page: "freunde", section: "compare", match: "rangliste" };
    case "encryptedGrants":
      return { page: "freunde", section: "encryptedGrants", match: "verschl" };
    case "dawarich":
      return { page: "dienstek", service: "dawarich" };
    // The Standort page became TravTrack (web redesign, 2026-11-05): its four
    // sections, and the "history" section that was folded into the page, moved.
    case "locationProvider":
      return { page: "tt-aufz", section: "ttRecording" };
    case "tripRecording":
      return { page: "tt-aufz", section: "ttRecording", match: "aufz" };
    case "stayScan":
      return { page: "tt-erk", section: "ttDetect" };
    case "travTrack":
      return { page: "tt-aufz", section: "ttZones" };
    case "history":
      return { page: "tt-daten", section: "ttSources" };
    case "notifications":
      return { page: "erinnerungen" };
    case "externalServices":
      return { page: "dienstek" };
    case "features":
      return { page: "fluege", section: "features" };
    case "lodgingPreferences":
      return input.isAdmin ? GEOCODER_TARGET : { page: "anzeige" };
    case "admin":
      return { page: input.isAdmin ? "allgemein" : "profil" };
    default:
      return undefined;
  }
}

/** The first page that lists an id as a section or an alias of one. */
function ownerOfAnchor(anchor: string, among?: readonly string[]): string | undefined {
  return (among ?? SETTINGS_REGISTRY.map((p) => p.id)).find((id) => validAnchors(id).has(anchor));
}

/** The page among `pages` whose registry holds the row, and the mount that draws it. */
function homeOfRow(
  rowId: string,
  pages: readonly string[]
): { page: string; mount: string | undefined } | undefined {
  for (const id of pages) {
    for (const group of SETTINGS_REGISTRY.find((p) => p.id === id)?.sections ?? []) {
      const row = group.rows.find((r) => r.id === rowId);
      if (row) return { page: id, mount: row.mount };
    }
  }
  return undefined;
}

function settingsTarget(
  pageSeg: string | undefined,
  section: string | null,
  tab: string | null,
  match: string | null,
  input: AddressInput
): Target {
  // A removed page named without a section stands for the section that took
  // its content — as the page itself or, pre-2.7, as `?tab=`.
  const removed = pageSeg ?? tab ?? undefined;
  const fromRemoved = removed ? lookup(REMOVED_PAGES, removed) : undefined;
  const named = first(section, fromRemoved);
  const raw = named ? (lookup(SECTION_ALIASES, named) ?? named) : null;

  // The old Standort page, named without a section, is the TravTrack page.
  if (!named && (pageSeg ?? tab) === OLD_LOCATION_PAGE) return { page: "tt-aufz" };

  // A page of the area as it was before settings v3: its section is looked for
  // on the pages its content moved to, and the page alone lands on the first.
  const oldKey = pageSeg ?? tab ?? undefined;
  const oldPages = oldKey ? lookup(OLD_PAGES, oldKey) : undefined;
  if (oldPages && !findAreaPage(oldKey)) {
    // A row the address names (`?match=`) decides the page: the old page's rows
    // moved apart, and the section alone would pick the wrong half.
    const home = match ? homeOfRow(match, oldPages) : undefined;
    if (home) return { page: home.page, section: home.mount ?? raw ?? undefined };
    const owner = raw ? ownerOfAnchor(raw, oldPages) : undefined;
    if (owner) return { page: owner, section: raw ?? undefined };
    // A section none of its pages holds (the old tables moved some across pages
    // before) is looked up on its own, below; none named is the page itself.
    if (!raw) return { page: oldPages[0] };
  }

  if (raw) {
    // A page of the area that lists the id keeps it.
    if (pageSeg && findAreaPage(pageSeg) && validAnchors(pageSeg).has(raw)) {
      return { page: pageSeg, section: raw };
    }
    const special = settingsSectionTarget(raw, input);
    if (special) return special;
    const owner = ownerOfAnchor(raw);
    if (owner) return { page: owner, section: raw };
  }

  const pageId = pageSeg ?? tab ?? undefined;
  if (pageId && findAreaPage(pageId)) {
    // A row that left this page follows it (the incoming calendar and the plugins
    // moved from Erkennung to Quellen & Automatik, 2026-12-04).
    const moved =
      match && !homeOfRow(match, [pageId])
        ? homeOfRow(
            match,
            SETTINGS_REGISTRY.map((p) => p.id)
          )
        : undefined;
    if (moved) return { page: moved.page, section: moved.mount };
    return { page: pageId };
  }
  const oldOnly = pageId ? lookup(OLD_PAGES, pageId) : undefined;
  if (oldOnly) return { page: oldOnly[0] };
  if (pageId === "views") return { page: "anzeige" };
  if (pageId === "privacy") return { page: "freunde" };
  if (pageId === "companions") return { page: "freunde", section: "companions" };
  if (pageId) return { page: DEFAULT_AREA_PAGE };

  const last = input.lastPage && findAreaPage(input.lastPage) ? input.lastPage : null;
  return { page: last ?? FIRST_VISIT_PAGE };
}

/** The hash as a section id; a malformed escape (`#%`) names nothing rather than throwing. */
function decodedHash(hash: string): string | null {
  if (!hash.startsWith("#")) return null;
  try {
    return decodeURIComponent(hash.slice(1)) || null;
  } catch {
    return null;
  }
}

/** The canonical form of an address: `path?query#hash`, in a fixed order. */
export function resolveAddress(input: AddressInput): ResolvedAddress {
  const segments = input.pathname.split("/").filter(Boolean);
  const fromAdmin = segments[0] === "admin";
  const pageSeg = segments[1];
  const params = new URLSearchParams(input.search);
  const hashSection = decodedHash(input.hash);
  const section = first(params.get("section"), hashSection);
  const tab = params.get("tab");

  const target = fromAdmin
    ? adminTarget(pageSeg, section, tab)
    : settingsTarget(pageSeg, section, tab, params.get("match"), input);
  if (target.external) return { to: target.external, adminOnly: false };

  let page = target.page ?? DEFAULT_AREA_PAGE;
  let sectionId = target.section;
  let matchRow = first(target.match, params.get("match"));
  // Before settings v3 a card was named by the hash as well as by `?service=`;
  // a page of today's area keeps its own anchors.
  const legacy = !fromAdmin && !(pageSeg && findAreaPage(pageSeg));
  const cardHash = legacy && hashSection && CARD_HASH_IDS.has(hashSection) ? hashSection : null;
  let service = first(
    target.service,
    SERVICE_PAGES.has(page) ? first(params.get("service"), cardHash) : null
  );
  if (service && service === cardHash && sectionId === cardHash) sectionId = undefined;
  // A card of the catalogue names a place: the ones with a page of their own
  // since settings v3 S5 send the address there, and a card only the server has
  // is on the server's half, not the account's.
  if (service && SERVICE_PAGES.has(page)) {
    const moved = lookup(MOVED_CARD_TARGETS, service);
    if (moved) {
      page = moved.page ?? page;
      sectionId = moved.section;
      matchRow = moved.match ?? null;
      service = null;
    } else if (page === "dienstek" && !ACCOUNT_CARD_IDS.has(service)) {
      if (input.isAdmin) page = "dienste";
      else service = null;
    }
  }
  let adminOnly = fromAdmin && !input.isAdmin && page !== "ueber";
  let fallback = false;
  if (ADMIN_AREA_PAGES.has(page) && !input.isAdmin) {
    // The next page of the account's own, with the line that says why.
    page = OWN_FALLBACK[page] ?? DEFAULT_AREA_PAGE;
    fallback = true;
    adminOnly = true;
  }
  // A page drawing ONE mount: that mount's name is the page's address — unless a
  // closed gate gives way to the name alone (Telefone: `?section=devices`).
  const only = findAreaPage(page)?.sections;
  const nameIsAddress = only?.length === 1 && sectionId === only[0].id && !only[0].gateYieldsToLink;
  if (fallback || nameIsAddress) sectionId = undefined;

  const query = new URLSearchParams();
  if (fallback) return { to: `/settings/${page}`, adminOnly };
  if (service) query.set("service", service);
  const user = page === "nutzer" ? params.get("user") : null;
  if (user) query.set("user", user);
  if (matchRow) query.set("match", matchRow);
  if (target.expert || params.get("expert") === "1") query.set("expert", "1");
  // The map's gear carries the shown range to export and delete.
  if (page.startsWith("tt-")) {
    for (const key of ["from", "until"]) {
      const value = params.get(key);
      if (value) query.set(key, value);
    }
  }

  const search = query.toString();
  return {
    to: `/settings/${page}${search ? `?${search}` : ""}${sectionId ? `#${sectionId}` : ""}`,
    adminOnly,
  };
}
