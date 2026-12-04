# Sources and automation — inventory, flow, generalisation, settings and wiki

Date: 2026-12-04 · Status: concept, no feature code · Branch: `docs/sources-and-automation`
(off `forgejo/main` @ `0414e711d`, 2.8.0-rc.64).

Companion document: the read-only security review runs in parallel and lands as
`docs/superpowers/specs/2026-12-04-sources-security-review.md` on its own branch. Section 4 below
lists the risks this inventory ran into and points there for the exploitability side; it does not
repeat that review.

Goal (owner): the wiki (travstats.de/docs) and the web app's settings explain how every
information source and automation fits together, with visual aids — and the product stops
assuming the owner's own setup (work calendar "Arbeit", a customer-archive plugin, IONOS mail,
Immich + PhotoPrism, a home signature).

All file paths are relative to the repository root unless noted. "Default" means the value a
new account or instance gets from `backend/prisma/schema.prisma` or the code named.

---

## 1. Inventory

### 1.1 Where the settings live today

The settings area has 34 pages in four areas (`frontend/src/pages/Settings/area/areaModel.ts`,
data generated from `docs/superpowers/specs/2026-11-11-settings-v3/settings-data.json`):
**Mein Konto** (15), **TravTrack** (4, shown only while `travTrackHeld` / `locationSourceHeld`),
**TravPlan** (2), **Server** (13, admin). The sources and automations of this document are spread
over nine of them:

| Page (id) | Area | What of this document it holds |
|---|---|---|
| Einrichtung & Zustand (`einrichtung`) | Konto | readiness checks (`shared/readinessCatalogue.ts`) — none for calendar, plugins, mail auto-attach or purposes |
| Reisearten (`reisearten`) | Konto | home + home airport (`P("home")`, `P("homeAirport")`) |
| Reisen & Vorschläge (`reisen`) | Konto | auto-create trips, trip suggestions incl. per-purpose switches, journey questions (`InboxSuggestionsSection.tsx`, `JourneySuggestionsRow.tsx`), and the OUTGOING calendar feed ("Kalender-Abo") |
| Verbundene Dienste (`dienstek`) | Konto | Immich, PhotoPrism, Dawarich, Strava connections; nightly photo scan, visit photo auto-link |
| Daten (`daten`) | Konto | mail intake for the account (`MailIntakeSettingsCard` inside `components/Settings/ImportSection.tsx`) |
| Aufzeichnung & Orte (`tt-aufz`) | TravTrack | location source, recording, fixed places, privacy zones |
| Erkennung & Vorschläge (`tt-erk`) | TravTrack | stay suggestions, scan, photo evidence, fine tuning, **the INCOMING calendar** (`P("ttCalendar")`) and **external suggestion sources** (`P("ttPlugins")`) |
| Daten & Quellen (`tt-daten`) | TravTrack | questionable days, Dawarich/file import, export, delete, diagnosis |
| Funktionen / E-Mail / Dienste / Stammdaten | Server | internet master switch, SMTP + the instance mailbox (`MailIntakeAdminCard` in `ServerPages/ServerEmail.tsx`), the external-services catalogue, chain master data (`A("lodgingChainsMasterData")`) |

Two facts follow directly. The **incoming** calendar and the plugins sit under TravTrack and are
gated by `TT = { when: "travTrackHeld" }` — although the business-trip suggestion on the
"Reisen" page depends on them and works from bookings alone. And "Kalender" names two opposite
things: the outgoing ICS feed on `reisen` and the incoming calendar source on `tt-erk`.

### 1.2 Sources and automations

| # | Name | Reads | Writes / suggests | Default | Switch (Settings) | Needs |
|---|---|---|---|---|---|---|
| S1 | **Calendar** (`services/calendar/*`, `travtrack/visits/calendarMatch.ts`) | CalDAV collections (`caldav.ts`, ≤50 collections) or an ICS URL (`icsParse.ts`, 5 MB, worker with 256 MB heap); only the days of a run, in memory, nothing stored (`calendarMatch.ts` header) | evidence on a stop finding (`evidence.calendar`), `PurposeEvidence` for business trips (`tripSuggestions/calendarEvidenceCache.ts`, 10 min cache) | a source is `enabled=true` once added (`CalendarSource`); nothing until one is added; catalogue `calendar` (personal, policy = admin kill switch) | TravTrack → Erkennung → Kalender; admin: Dienste → catalogue | URL + user/app password; **rules** for a purpose; optional `calendar_geocode_locations` (default `false`) |
| S2 | **Calendar rules** (`calendar/rules.ts`) | event title, CalDAV collection name/href | `purpose` (`private`/`business`), name template (`{title}`, `{location}`, `{titleAfterToken}`), a place, the visit type (the keyword token) | none ("unknown stays unknown"); max 50, ordered, first match wins | same page, `CalendarRulesEditor` | — |
| S3 | **Suggestion plugins** (`services/plugins/*`, contract `contract.ts` v1, template `packages/travstats-plugin-template`) | a stop: time, rounded coordinates (`precision` default `100m`), nearest place, venue, address, locale `de`/`en` | ≤5 candidates per stop with `purpose`, `externalRef` (`{id,label,fields}`), confidence, reason; a plugin-fed list; maintenance writes back into the plugin's archive only with a ticket (`maintenance.ts`) | `enabled=true` once added, `backfillAllowed=false`; 60 calls/h, 300/day (`ask.ts`) | TravTrack → Erkennung → Externe Vorschlagsquellen | an HTTPS endpoint, a signing secret (`signing.ts`) |
| S4 | **TravTrack points** (`travtrack/ingest.ts`, `tripRecording`) | Companion uploads, OwnTracks/Overland, Dawarich, GPX/GeoJSON/KML import | points, gaps, privacy cut (`privacyCut.ts`, zones) | `trip_recording_enabled=true`; area offered by the admin (`Funktionen → Bereiche`) | TravTrack → Aufzeichnung & Orte | a paired phone or a Dawarich key |
| S5 | **Stops, legs, modes** (`travtrack/legs/*`, `stopPlaces/*`) | points | stops (wander 100 m), legs with mode (car/foot/train by speed: `autoMode.ts`, `speedMode.ts`), stop evidence (venue 50/150 m, plugin 150/1000 m, dwell 30 min — `stopEvidence.ts`) | on with TravTrack | Erkennung → Feinabstimmung | — |
| S6 | **Home and its signature** (`services/home/*`, `tripSuggestions/context.ts`, `rejectionMemory.ts`) | home periods (residence + home airport), else the most-flown airport ("estimated") | "away" = > 50 km from home (`shared/tripSuggestionRules.ts` `AWAY_KM`, and a second copy in `locationEvidence/trips/awayPeriods.ts`); a dismissed card's memory is keyed by the home signature, so a move re-asks | home unset → estimated from flights | Konto → Reisearten → Zuhause | a home period |
| S7 | **Away periods / trip questions** (`locationEvidence/trips/*`) | track derivation + home | "were you on a trip?" questions: window 60 days, ≤3 new per run (`suggest.ts`), accept re-checks 80 % (`accept.ts`) | with TravTrack | Erkennung | home |
| S8 | **Explored map** (`travtrack/explored/*`) | points | cells, privacy-zone raster | with TravTrack | none of its own | — |
| S9 | **Time at places** (`services/timeAtPlaces/*`, spec `2026-11-29-time-at-places.md`) | stops, fixed places of kind home/work/customer, stays | sessions per category, purpose, **customer** (`customer:<name>` totals, `figures.ts`) | with TravTrack | Aufzeichnung → Feste Orte | fixed places |
| S10 | **Mail intake** (`services/mailIntake/*`, forgejo#313) | an IMAP folder of the account (`kind=imap_folder`, folder default `INBOX`) or the instance mailbox behind plus-addresses (`instance_mailbox`, `addressToken.ts`); IDLE watchers | pre-filter by sender catalogue (`bookingSenders.json`: 172 brands in 8 classes) + keywords (DE/EN only), class (`classify/*`), parse, **results** (`results/*`: create, match, attach) | `MailIntakeSource.enabled=false`; catalogue `mailIntake` instance-level | Konto → Daten → Einlesen (account); Server → E-Mail (instance mailbox) | IMAP host/port/user/password (no OAuth: `grep -i oauth services/mailIntake` is empty) |
| S11 | **Mail auto-attach** (`results/autoAttachGuards.ts`) | the kept original's TOPMOST `Authentication-Results` | the mail original as a document on the matched entry | on whenever guards pass; **never** without a configured `authserv_id`; suggestion after ≥10 agreeing mails (`authservSuggestion.ts`) | same card | `authserv_id`, sender in catalogue, not shared/linked |
| S12 | **Photos** (`services/photoLinking/*`, `tripPhotoLinks/*`, `photoJourneys/*`, `immich/*`, `photoprism/*`) | Immich (link or import mode), PhotoPrism (source of truth, Immich deduped — `dedupe.ts`) | 5–10 photos per visit/entry (`photo_auto_link_cap`, default 6, `cap.ts`); album proposals; nightly visit scan (`photo_journey_nightly_scan`, default `false`); photos as stay evidence (`stay_suggestions_immich_evidence`, default `true`) | per connection | Konto → Verbundene Dienste; TravTrack → Erkennung → Belege | URL + key/app password |
| S13 | **Place chains / brand rules** (`places/brandRules.ts`, `travtrack/visits/chainBranch.ts`, `PlaceListBrandRule`) | stop + nearby POIs (geocoder, Overpass) | "<Brand> <Ort>" finding; auto-accepted visit marked `brandRule` when `autoAccept` | rule: `autoAccept=false`, dwell 5–60 min, 100 m, auto-accept ≤ 60 m; chain-branch path hard-coded ≥ 10 min, ≤ 75 m | on the place list ("Ortslisten"), not in Settings | a smart list with a brand rule |
| S14 | **Purposes** (`shared/purpose.ts`, `services/purpose/*`, `frontend/src/shared/purposeCatalogue.ts`) | entries, rules, plugin answers | kind `private`/`business` (null = unknown) + detail key `builtin:*` / `custom:*` | unknown | per entry; custom purposes in Reisen | — |
| S15 | **Trip suggestions by purpose** (`services/tripSuggestions/*`, spec `2026-12-01-trip-suggestions-by-purpose.md`) | all countable entries, home, TravTrack decisions, `PurposeEvidence` | inbox cards (≤3 open, `stream.ts`), "Dienstreise …"/"Business trip …" names (`purposeGate.ts`) | `trip_suggestions_enabled=true` **but** `trip_suggestion_purposes=NULL` = both purposes off (`PURPOSES_OFF`); quiet days 14 | Konto → Reisen & Vorschläge | home; for business + `requireEvidence`: a business calendar rule or plugin |
| S16 | **Auto-create trips** (`tripDetectionService.ts`) | flights/bookings | trips directly, no inbox | `auto_create_trips=true` | Reisen & Vorschläge | — |
| S17 | **Journey questions** (`locationEvidence/journeys/*`) | track segments ≥ 20 km, ≥ 10 points, median 15–300 km/h (`segment.ts`) | "what was this ride?" (rail/bus/roadtrip), ≤ 7 new per run, 7-day window; unanswered = inferred (car; train at train speed) | `journey_suggestions_enabled=false` (owner, 2026-12-03) | Reisen & Vorschläge → Fahrten abfragen | TravTrack |
| S18 | **Stay suggestions** (`dawarich/stays/*`, `travtrack/stays.ts`) | stops from Dawarich or TravTrack | stays/visits in the inbox; optional LLM place class (`stay_suggestions_llm_place_classification=false`) | `stay_suggestions_enabled=true` | TravTrack → Erkennung → Aufenthalte | a location source |
| S19 | **Day view** (`travtrack/dayView.ts`, `dayContext.ts`, `dayDerivation.ts`) | everything of one local day | read-only composition; answer buttons into the same accept paths | with TravTrack | — | — |
| S20 | **Inbox** (`/pending-updates`, `services/inbox`, `pendingUpdates`, share notices) | all of the above | the one place where suggestions are accepted, dismissed (quiet days) or answered | always | Reisen & Vorschläge → Posteingang | — |
| X1 | **External-services catalogue** (`services/externalServices/catalogue.ts`) | — | per service: admin switch (`enabled` binding), account fields, tests; under the internet master switch | accounts/paid/personal **off**, public infrastructure **on** (`alwaysOn` geocoder) | Server → Dienste; Konto → Verbundene Dienste | — |
| X2 | **Consent gates** (`externalServices/useConsent.ts`, `plugins/maintenance.ts`) | — | `409 CONFIRMATION_REQUIRED` with a disclosure before location data leaves; single-use ticket for plugin writes | always | inline dialog | — |

---

## 2. The flow

Sources produce **evidence**; evidence is attached to a **candidate** (a stop, an absence, a
segment, a mail result); a **gate** turns a candidate into a **suggestion** in the inbox or, for a
few explicitly marked automations, into an **entry** directly. Every automatic entry carries its
provenance and is undoable.

```mermaid
flowchart LR
  subgraph SRC[Sources]
    CAL[Calendar<br/>CalDAV / ICS]
    PLG[Plugins<br/>contract v1]
    TRK[TravTrack points<br/>Companion / OwnTracks / Dawarich]
    MAIL[Mail intake<br/>IMAP folder / instance mailbox]
    PHO[Photos<br/>PhotoPrism ⊃ Immich]
    BOOK[Entries<br/>flights, stays, rail …]
    HOME[Home periods]
  end

  subgraph EV[Evidence]
    RULES{Calendar rules<br/>first match wins}
    STOPS[Stops & legs<br/>mode by speed]
    AWAY[Away periods<br/>> 50 km from home]
    PEV[PurposeEvidence<br/>business days]
    MRES[Mail result<br/>class + parse + match]
  end

  subgraph GATE[Gates]
    PG{Purpose gate<br/>business needs a backed night;<br/>requireEvidence?}
    TD{Trip or day visit?<br/>≥ 1 night away, ≥ 2 new entries;<br/>implied night only > 150 km}
    AA{Auto-attach guards<br/>authserv-id, DMARC/DKIM,<br/>known sender, not shared}
    BR{Brand rule<br/>autoAccept ≤ 60 m?}
    SW{Account switches<br/>per purpose, journeys, stays}
  end

  subgraph OUT[Outcome]
    INBOX[(Inbox<br/>/pending-updates)]
    ENTRY[(Entries & trips)]
    DAY[Day view]
  end

  CAL --> RULES --> PEV
  PLG --> PEV
  PLG --> STOPS
  TRK --> STOPS --> AWAY
  HOME --> AWAY
  BOOK --> AWAY
  PHO --> STOPS
  MAIL --> MRES
  AWAY --> TD --> PG --> SW
  PEV --> PG
  STOPS --> BR
  BR -- auto --> ENTRY
  BR -- suggest --> INBOX
  STOPS --> SW
  SW --> INBOX
  MRES --> AA
  AA -- pass --> ENTRY
  AA -- fail: Anhängen --> INBOX
  INBOX -- accept / answer --> ENTRY
  ENTRY --> DAY
  INBOX -. dismiss: quiet days, keyed by home signature .-> TD
```

### 2.1 Rules that decide

| Question | Rule | Home in code |
|---|---|---|
| Is a day "away"? | > 50 km from the home of that day; before the first home period the first home counts; no home → the most-flown airport | `shared/tripSuggestionRules.ts` `AWAY_KM`, `tripSuggestions/context.ts` `resolveHome` |
| Is an unrecorded night away? | only if both days are > 150 km from home | `IMPLIED_NIGHT_KM` |
| Is an absence a trip? | ≥ 1 night (`MIN_NIGHTS_AWAY`) and ≥ 2 trip-less entries (`MIN_NEW_TRIP_ENTRIES`); silence up to 2 days is bridged (`BRIDGE_DAYS`); a home-airport arrival + departure within 6 h is a layover | `tripSuggestions/proposals.ts`, `absences.ts` |
| Business or private? | business when `PurposeEvidence` covers a day of the run (±1 day) or all anchor members are business entries; else private (unknown included) | `purposeGate.ts` |
| Business trip or day visit? | a business trip needs a **backed** night (a stay, night train, or a TravTrack night away); the implied night does not count — a customer 90 km away on consecutive days stays a place visit | `purposeGate.ts` header |
| Is the card shown? | `trip_suggestions_enabled` AND the purpose's switch; `requireEvidence` hides business cards without a calendar/plugin backing; hidden cards are counted (`HiddenCounts`) | `settings/suggestionSwitches.ts`, `purpose/hiddenCounts.ts` |
| What is the trip called? | "Dienstreise"/"Business trip" + up to 3 towns + up to 2 visit types (keyword tokens); the customer never enters the name | `purposeGate.ts` `NAME_MAX`, `MAX_PLACES`, `MAX_TYPES` |
| When may it come back after a dismissal? | `quietDays` (default 14, max 90) over the same days, same home signature | `rejectionMemory.ts` |

### 2.2 Where the user overrides

- **Before**: calendar rules (order, purpose, name template), plugin precision and backfill, privacy
  zones, fixed places, per-purpose switches, `requireEvidence`, journey questions, photo cap.
- **At the gate**: every inbox card can be accepted, edited, dismissed (quiet days) or answered;
  a mail result that failed a guard offers "Anhängen".
- **After**: every automatic write carries provenance (`brandRule`, `import`, `mail`) and an undo;
  purpose and purpose key are editable per entry and inherited to a trip (`purpose/tripInheritance.ts`).

---

## 3. Generalisation list (where the product assumes the owner's setup)

Measured in code on `0414e711d`. "Proposal" is the generic form.

| # | Assumption | Evidence | Proposal |
|---|---|---|---|
| G1 | **Purpose is binary.** Rules, plugins, evidence and the trip gate know only `private`/`business`; custom purposes exist only as detail keys. A volunteer, a student, a musician on tour, someone with two employers cannot route evidence to their own purpose | `calendar/rules.ts` `purpose: z.enum(["private","business"])`; `plugins/contract.ts` `purpose`; `PurposeEvidence` "business-backed visit" | keep the two kinds as the counting axis, but let a rule and a plugin answer carry a **purpose key** (`builtin:*`/`custom:*`); the gate reads the kind from the key; "Dienstreisen vorschlagen" becomes "Reisen mit Beleg vorschlagen" per purpose |
| G2 | **Business evidence = calendar or "customer" plugin.** UI copy equates a plugin answer with a customer visit, and the "missing" hint names the owner's calendar | `i18n/resources/de/settingsRows.json` `dienst.s` "Mit Kalendertermin oder Kundenbesuch", `dienst.missing` "Kalenderregel für Arbeit fehlt"; `dataQuality.json` `plugin_one` "Kundenbesuch"; `timeAtPlaces` "Zeit bei Kunden" | neutral copy ("Termin oder Plugin-Beleg", "Keine Kalenderregel mit Zweck Geschäftlich"); a plugin declares in its hello what its answers are (`kinds` already exists: `contract.ts` l.166) and the UI uses that label |
| G3 | **Home radius and night distances are tuned to a Munich-style metro.** 50 km "away" is justified with MUC/BER/FRA; 150 km implied night; and `AWAY_KM` exists twice | `shared/tripSuggestionRules.ts` comments; `locationEvidence/trips/awayPeriods.ts:48` second `AWAY_KM = 50` | one constant (import it), and an account setting "Ab wann bist du unterwegs?" (25/50/100/150 km) under Reisearten → Zuhause; for a commuter-belt or rural user 50 km is daily life |
| G4 | **The incoming calendar and plugins live under TravTrack.** A user without TravTrack (bookings only) cannot reach the calendar that powers business-trip evidence on the Reisen page | `areaModel.ts` `P("ttCalendar", TT)`, `P("ttPlugins", TT)`; `TT = { when: "travTrackHeld" }`; `purposeGate` works from bookings | move both to a source page outside TravTrack ("Quellen"); TravTrack keeps a link |
| G5 | **Two things called "Kalender".** The outgoing feed (Reisen → Kalender-Abo) and the incoming source (TravTrack → Kalender) | `settings-data.json` page `reisen` section "Kalender"; page `tt-erk` section "Kalender" | rename: "Kalender-Abo (ausgehend)" vs "Kalender als Quelle"; both list on the overview with an arrow direction |
| G6 | **Mail keywords only German and English; sender catalogue Europe-centric.** 172 brands, DACH-heavy (CHECK24, HRS, Buchbinder, alltours, Schauinsland, weg.de); keyword lists `de` and `en` only | `mailIntake/bookingSenders.json` | keywords per locale in the template repo (as sender domains already merge from templates, `prefilter.ts`); the user can add own sender domains (exists) and own keywords; show "N bekannte Absender, Sprachen: DE, EN" on the card |
| G7 | **IMAP with password only.** No OAuth2/XOAUTH2: Microsoft 365/Outlook.com have retired basic auth for IMAP; Gmail needs 2FA + app password. Works for IONOS, Posteo, mailbox.org, a self-hosted server | `grep -i oauth backend/src/services/mailIntake` → nothing | state it in the setup ("Gmail: App-Passwort; Outlook/Microsoft 365: Weiterleitung an die Instanz-Adresse"); recommend the instance mailbox + plus-address forwarding as the provider-independent path; OAuth2 as a later option |
| G8 | **Auto-attach depends on the receiving server writing a usable `Authentication-Results`.** IONOS, Gmail, Microsoft do; many small hosts and forwarded mail do not, so auto-attach stays idle without telling why | `autoAttachGuards.ts` guard 1; `authservSuggestion.ts` needs ≥ 10 agreeing mails | readiness check "Auto-Anhängen inaktiv: keine authserv-id" with the suggestion button; wiki page per provider family |
| G9 | **Calendar rules are keyword/collection rules for one naming style.** A keyword token is matched case-insensitively at a word boundary: a short token like the owner's "WAR" also matches the German word "war" ("Geburtstag war schön") | `calendar/rules.ts` `tokenAt` (flag `iu`); token `min(1)` | a "case-sensitive" option (default on for tokens ≤ 4 characters), a minimum length of 2, and a **preview**: "Diese Regel träfe in den letzten 90 Tagen N Termine" |
| G10 | **Trip names and plugin locale are DE/EN only** | `trip/tripGrouping.ts` `TripNameLanguage = "de" \| "en"`; `contract.ts` `locale: z.enum(["de","en"])` | fine for today's two UI languages; make the contract's `locale` a BCP-47 string now (additive within v1 is not possible for an enum narrowing — plan it for v2) |
| G11 | **Photos: PhotoPrism is the source of truth, Immich its subset** — the owner's setup. Someone with only Immich is fine; someone with both but Immich primary gets PhotoPrism-first ordering | `photoLinking/dedupe.ts`, CLAUDE.md "PhotoPrism is the source of truth" | a "primary photo library" choice when both are connected (default PhotoPrism, as now) |
| G12 | **Chain matching uses two minimum dwells** — the rule's own `minDwellMinutes` (default 5) and the chain-branch step's constant 10 min / 75 m | `schema.prisma` `PlaceListBrandRule`; `chainBranch.ts` `CHAIN_MIN_MINUTES`, `CHAIN_RADIUS_M` | read the rule's values in the chain-branch step too (or show both on the rule) |
| G13 | **Home is assumed to be one place.** Two homes (week flat + family home), shift work or a nomad have no model beyond successive periods; the estimate from the most-flown airport is the owner's frequent-flyer pattern | `tripSuggestions/context.ts` `resolveHome` | a "second home" fixed place that counts as home for the away rule; the estimated home is shown as such on the overview |
| G14 | **New-account defaults contradict each other.** `trip_suggestions_enabled=true` but purposes `NULL` = both off: the master switch reads "on" and nothing is ever proposed | `schema.prisma` l.1213/1218; `suggestionSwitches.ts` `PURPOSES_OFF` | the guided setup sets them together; the overview shows "an, aber keine Art gewählt" |

---

## 4. Risks and wrong assumptions

Exploitability, threat model and fixes for security issues: see
`2026-12-04-sources-security-review.md`. Here: each place where an automation can misfire
silently, data can travel further than the user expects, or a setup looks configured but is idle.
"Verify" marks a point measured only far enough to name it.

| # | Risk | Evidence | Fix or visible warning |
|---|---|---|---|
| R1 | **Calendar locations go to the public geocoder.** With `calendar_geocode_locations` on, an event's location text (often a customer address) is sent to the configured geocoder — by default the public Nominatim (`DEFAULT_NOMINATIM_URL`), a catalogue service marked `alwaysOn`; no `useConsent` disclosure | `travtrack/visits/calendarMatch.ts` → `geo/nominatim.ts geocodeAddressDetailed`; `catalogue.ts` `geocoder.alwaysOn` | the switch text names the host ("sendet Terminorte an nominatim.openstreetmap.org"); route it through `useConsent` like map matching; overview badge "Terminorte → öffentlicher Geocoder" |
| R2 | **A whole-source calendar rule makes everything business.** A `calendar` rule without `collection` covers every collection of the source — with iCloud/Google that is the family calendar too | `rules.ts` "absent = the whole source" | the editor requires a collection when the source has more than one; preview count (G9) |
| R3 | **A short keyword matches too much** (see G9: "WAR" vs "war"); a keyword rule without `sourceId` applies to every calendar | `rules.ts` `tokenAt`, `if (rule.sourceId && …)` | as G9; show the rule's scope ("alle Kalender") in the list |
| R4 | **Customer names can reach another account through a linked trip.** A business place visit (place named after the plugin's or the event's customer) on a linked trip is a shareable `placeVisit`; the adapter copies the place, only the purpose key is mapped | `sharing/shareTypes.ts` `placeVisit`; `sharing/adapters/placeVisit.ts` `createCopy`/`apply` — no purpose filter seen (verify `typePrefs.ts`) | default: business-purpose visits are not shared (or ask per item, as the owner rule for one-sided entries already does); the share preview lists them |
| R5 | **Trip names keep customers out; other surfaces do not.** The trip name excludes customers by design, but time-at-places stores `customer:<name>` totals and the inbox card lists customers; account export carries them (`export/allDataExport.ts`) | `timeAtPlaces/figures.ts`, `rebuild.ts` | fine for the account's own export; verify that share links, federation leaderboards and the MCP server never read `customer` (security review) |
| R6 | **Raw error objects in logs.** Mail pipeline and results log `err: error` on parse/classify/attach failures; a Prisma or parser error message can embed field values (subject, sender, booking text) | `mailIntake/pipeline.ts:434`, `results/run.ts:282`, `results/evaluate.ts:89,112,262` | log `errorKind` + message class only, as `mailFetcher.ts` already does with `classifyImapError`; a test that a failing parse logs no subject |
| R7 | **Auto-attach looks on but is idle** without `authserv_id` (guard 1 never passes); results then wait as "Anhängen" with no hint why | `autoAttachGuards.ts`; `MailIntakeSource.authservId` nullable, no readiness check (`readinessCatalogue.ts` has `user.mailForwarding`, `admin.bookingMailbox`, nothing for authserv) | readiness check + overview state "Auto-Anhängen: aus, weil keine authserv-id" with the suggestion |
| R8 | **Trip suggestions look on but are idle** (G14) — and with `requireEvidence` on but no business rule/plugin every business card is hidden; the count exists but sits on the Reisen page only | `suggestionSwitches.ts`, `hiddenCounts.ts` | overview: "Dienstreisen: 0 Belege — keine Kalenderregel mit Zweck Geschäftlich" |
| R9 | **A failed calendar read is not "no events".** Handled correctly in the engine ("Belege sind unbekannt, nicht leer"), but the state lives only as copy on one row; the stop scan leaves the day owed | `settingsRows.json` `calendarFailed`; `calendarMatch.ts` header | overview shows last read time and failure kind per source (`calendar/errors.ts` kinds already exist) |
| R10 | **Plugin data leaves at stop granularity.** Coordinates rounded to 1/100/1000 m, never the account's identity — but a 1 m precision plugin on a third-party host receives the user's exact stops, and plugin calls are not behind `useConsent` (adding the plugin is the consent). Privacy circles are applied in the backfill and the visit projection (`plugins/backfill.ts`, `travtrack/visits/project.ts`) — verify the re-ask path (`stopPlaces/acceptVisit.ts reaskPlugins`) | `plugins/ask.ts` header, `registry.ts` precision | overview lists each plugin with host, precision and "LAN/Internet"; a non-LAN host with 1 m precision gets a warning |
| R11 | **Brand-rule auto-accept by POI name prefix.** "McDonald's Völs starts with McDonald's"; a short brand name can prefix an unrelated POI within 60 m and create a visit unasked | `chainBranch.ts` header | require `brand:wikidata` for auto-accept when the brand has one; the name-prefix path only suggests |
| R12 | **Mail folder default `INBOX`.** A personal mailbox's whole inbox is read and pre-filtered; kept originals are stored for matched mails | `schema.prisma` `MailIntakeSource.folder @default("INBOX")`, `keptOriginal.ts` | setup recommends a dedicated folder or the forwarding address; card says how many mails were read vs kept |
| R13 | **Estimated home decides "away".** With no home set, the most-flown airport stands in — a wrong estimate turns home days into trips (or the reverse) without the user having set anything | `tripSuggestions/context.ts` `source: "estimated"`; `readinessCatalogue` `user.home` exists | overview shows "Zuhause geschätzt (MUC)" as a warning, not a footnote |
| R14 | **Defaults that act without a choice.** `auto_create_trips=true`, `stay_suggestions_enabled=true`, `stay_suggestions_immich_evidence=true`, `trip_recording_enabled=true`, a new calendar source/plugin `enabled=true` | `schema.prisma` l.1206–1240, 8783, 8855 | acceptable each (nothing leaves the server by them), but the overview names every automation that is on by default and lets the user turn it off in one place |

---

## 5. Settings proposal

### Option A — "Quellen & Automatik" overview page (recommended)

One page in Mein Konto, directly below "Einrichtung & Zustand", built as a **source-to-outcome
board** in three columns: *Quellen* → *Regeln & Belege* → *Was daraus wird*. Each card is live:

- state badge from data already on the server: connected / last read / last error kind
  (`calendar/errors.ts`, `mailIntake/errors.ts` `SOURCE_ERROR_KINDS`, `visitPhotoAutoLinkLastRun`,
  plugin `failures`, catalogue `enabled` binding);
- the *why idle* line, in one sentence (R7, R8, R13, G14): computed server-side as new readiness
  checks, so the readiness contract test and the DE/EN mirror test cover them;
- a link to the one setting that changes it (`?match=` anchors exist);
- the arrows between cards are drawn from a static dependency table (one file, both sides,
  mirror-tested like `readinessCatalogue`), lit when both ends are active.

Admin-only parts (catalogue switch, instance mailbox) show as a status line for ordinary accounts
("vom Server abgeschaltet"), as the registry's `audience` already does.

Why: it answers "what does this do for me and why is it quiet" on one screen, reuses the
readiness machinery (a check with an evaluator and a resolvable action is already a contract),
and needs no new data model.

### Option B — Guided setup "Was nutzt du?"

A four-step dialog (Kalender / Mail / Fotos / Standort) that asks which the user has, connects the
source, proposes the matching switches (e.g. calendar + "Geschäftlich" rule → business suggestions
on with `requireEvidence`), and ends on Option A's board. Good for new accounts; for an existing
account it would have to diff against what is set. Recommended as the **entry** into Option A
(button "Einrichten" on an idle card), not as the main surface.

### Option C — Inline "Wie hängt das zusammen" per page

A small diagram at the top of each affected page (Reisen, Erkennung, Daten, Verbundene Dienste)
showing that page's part of the flow. Cheapest, but repeats the diagram nine times and never
shows the whole; the owner's "UI-Texte kurz halten" rule (one line + ⓘ) argues against large
inline diagrams. Use only as an ⓘ link into Option A, anchored on the right card.

**Recommendation: A, with B as the onboarding path into it and C reduced to ⓘ links.** Also move
the incoming calendar and plugins out of TravTrack into a "Quellen" page (G4) and rename the two
calendars (G5); without that, the board's arrows point into a page the user may not see.

Council (one `ai-council -m codex,gemini` call, 2026-12-03), briefly:
- Codex: *"a source-to-outcome dashboard … Sources → Rules & evidence → Suggestions → Inbox/day
  view … Each automation shows its outcome and dependencies: 'Business trip suggestions idle: no
  calendar/plugin evidence.' Distinguish admin availability, user enablement, and per-use consent."*
- Gemini: *"Functional Pipeline ('Control Tower') … Ingest / Logic / Output … 'Pulse' indicators
  (Active/Idle/Error) explaining gaps … a 'Feature Readiness' score."*

Both converge on the pipeline board; this proposal takes Codex's admin/user/consent distinction
and drops Gemini's percentage score (a score over unlike sources is a number without meaning —
the "abstention is a result" rule).

---

## 6. Wiki proposal (travstats.de/docs, repo `Abrechen2/TravStatsWeb`)

Today the wiki (Starlight 0.38, English, `src/content/docs/docs/`) has `user-guide/`
(settings, trips, inbox, places …), `external-services/` (Dawarich, Ollama, SMTP, flight APIs),
`companion/`, `parsers/`, `operations/`. There is no page for TravTrack, the calendar source,
plugins, mail intake, photo links, purposes or trip suggestions. Mermaid is not installed
(`package.json`); add `astro-mermaid` (or render to SVG at build time).

Proposed tree (new section `sources-and-automation/`):

```
sources-and-automation/
  index.mdx                     Overview: the flow diagram, the board explained, "what runs by default"
  concepts/
    evidence-suggestions-entries.md   evidence → suggestion → entry; provenance and undo
    home-and-away.md                  home periods, estimated home, 50/150 km, nights
    purposes.md                       private/business, purpose keys, custom purposes, inheritance
    trip-or-day-visit.md              the decision table of §2.1 as a decision tree
    inbox-and-day-view.md             accept / dismiss / quiet days / answer
    privacy-and-consent.md            catalogue kinds, admin switch vs account consent, zones, precision
  sources/
    calendar.md        CalDAV vs ICS, collections, rules, per-provider notes (iCloud, Google, Nextcloud, Exchange)
    plugins.md         contract v1, precision, backfill, list feeds, maintenance tickets, template repo
    travtrack.md       recording, stops/legs/modes, fixed places, explored map, time at places
    mail.md            personal folder vs forwarding address, classes, results, auto-attach, authserv-id per provider
    photos.md          Immich, PhotoPrism, primary library, caps, nightly scan
    place-chains.md    brand rules, auto-accept, undo
  recipes/
    business-trips-from-calendar.md   "Dienstreisen aus dem Kalender": rule, purpose, requireEvidence, check
    customer-visits-via-plugin.md     an archive plugin as evidence
    bookings-by-forwarding.md         plus-address forwarding instead of IMAP credentials
    photos-on-visits.md
    chain-visits.md
    holidays-without-tracking.md      bookings + calendar only, no TravTrack
  privacy-and-responsibility.md       §7: what is stored where, how long, operator duties, safeguards
  troubleshooting/
    why-no-suggestion.md      symptom → board card → check → fix (R7, R8, R9, R13, G14)
    mail-not-attached.md
    calendar-not-read.md
```

Visual aids:

| Asset | How it is made |
|---|---|
| The flow (§2) as one Mermaid flowchart; trip-or-day-visit as a decision tree | **drawn** (Mermaid in the page, versioned with the docs) |
| Sequence "one Tuesday": a calendar event + track stop + plugin answer → business trip card | **drawn** (Mermaid sequence) |
| Screenshots of the board, each source card, the rule editor, an inbox card, the day view | **generated from the live app**: Playwright against a dev server seeded with `seed:dev-admin` plus a fixed demo calendar (ICS file in the repo) and a stub plugin from `packages/travstats-plugin-template`; iPad viewport 1366 (owner rule: the web is drawn for iPads); re-shot per release |
| Defaults table ("what runs by default") | **generated**: a script reading `schema.prisma` defaults and the catalogue, so the page cannot drift |
| Dependency matrix (feature × source) | **generated** from the same dependency table the board uses |
| Interactive explainer: toggle sources on/off and watch which automations light up | **drawn** once as a small island component on the docs site, fed by the generated dependency table |

The wiki is English today; the owner-facing German copy lives in the app. Keep the wiki English
and link each page from the matching board card (`ⓘ Mehr im Handbuch`).

---

## 7. Datenschutz und Verantwortung (wiki and app)

One part, two places: a wiki page `sources-and-automation/privacy-and-responsibility.md` (English
there, German copy below is the app's) and a section "Datenschutz & Verantwortung" at the foot of
the Option A board, plus the one-time notices of §7.4. Copy is German first; EN mirrors it in
the same change (`localeKeyParity.test.ts`). **All wording on responsibility, licence and warranty
in §7.3 is a proposal: to be checked by a lawyer before it ships.** Nothing here claims more than
the code does.

### 7.1 What each source stores, how long, how it is deleted (measured)

| Source | Stored on the operator's server | How long | Deleted by | Leaves the server |
|---|---|---|---|---|
| Mail intake | one row per fetched mail: sender, subject, status, reason, classifier verdict (`MailIntakeMessage`); the original of a kept mail as a document file (`keptOriginal.ts`, `documents/documentStore`); import results (`MailImportResult`) | rows: no retention sweep found (`grep mailIntakeMessage.deleteMany` → none outside account deletion — verify); an unfiled original: 30 days (`documentService.ts` `UNLINKED_TTL_DAYS`, hourly sweep); a filed original: as long as its entry | account deletion; deleting the entry/document; removing the source (verify that it cascades the rows) | nothing by itself; parsing may use the AI providers the admin enabled (catalogue `ai` slots) |
| IMAP credentials | host, user, password encrypted under the instance key (`sourceSettings.ts` `encrypt`), views carry `hasPassword` only | until removed | removing the source | to the mail server only |
| Calendar | the source (URL, encrypted credentials, collection list); **no events** — titles and times are read per run in memory (`calendarMatch.ts` header); an event that backed a finding leaves its name/purpose in that finding's evidence and in an accepted entry | source until removed; evidence as long as the finding/entry | removing the source; dismissing the finding; deleting the entry | the event location to the geocoder only with `calendar_geocode_locations` on (R1) |
| Location (TravTrack) | every point, derived stops, legs, visits, explored cells, time-at-places sessions | until the user deletes a range (`travtrack/deleteRange.ts`) or the account | Daten & Quellen → Zeitraum löschen; account deletion | stop coordinates to plugins (rounded), map matching / routing / AI help only after `useConsent` |
| Photos | references (asset ids, album links), never bytes in link mode; originals in import mode | as long as the link/entry | unlinking; deleting the trip | requests to the user's own Immich/PhotoPrism |
| Plugins | the plugin's URL and secret; each call (`SuggestionPluginCall`: time, count); answers as findings with `externalRef` (name, label, up to 6 fields) | as long as the finding/entry (verify a call-log retention) | removing the plugin; dismissing; deleting the entry | the stop (time, rounded coordinates, venue, address) to the plugin's host |
| Logs | structured logs without mail bodies by design, but see R6 | `logRetentionDays` (`logRetention.ts`) | daily retention job | — |
| Backups | everything above, credentials encrypted under the instance key, the key itself NOT in the archive (`backup/recoveryKey.ts`) | `BACKUP_RETENTION_DAYS` default 30 (`backupConfig.ts`) | retention | to the WebDAV target the admin configured |

### 7.2 Warning: these features raise the sensitivity of the server

App copy (board footer and the admin's Server → Datenschutz page):

> **Mit Mail, Kalender, Standort und Fotos liegen auf deinem Server sehr persönliche Daten.**
> Sichere ihn entsprechend: nur über HTTPS erreichbar, Anmeldung nur für Menschen, denen du
> vertraust, Zwei-Faktor oder Passkey für Admins, verschlüsselte Sicherungen außer Haus und den
> Wiederherstellungsschlüssel getrennt davon aufbewahren. ⓘ Mehr im Handbuch

Readiness checks that already back this up (`readinessCatalogue.ts`): `admin.publicUrl`,
`admin.backup`, `admin.offsite`, `admin.recoveryKey`, `admin.twoFactor`. Proposed new ones, shown
only when one of the sensitive sources is on: "Server ohne HTTPS erreichbar" and "Registrierung
offen" — both computable from admin settings.

### 7.3 Responsibility, licence and what the project does (to be checked by a lawyer)

Facts: `LICENSE` is AGPL-3.0; the README carries the badge and "AGPL-3.0-or-later" (l.440–442);
`SECURITY.md` exists. Proposed app text (Über TravStats and the board footer), **wording to be
checked by a lawyer**:

> **Du betreibst diesen Server.** Für die Daten, die darauf liegen, und für die Menschen, die du
> einlädst, bist du als Betreiber verantwortlich. TravStats ist freie Software unter der
> AGPL-3.0 und wird ohne Gewährleistung bereitgestellt (siehe Lizenz). Das Projekt tut, was es
> kann, um deine Daten zu schützen — was das konkret ist, steht unten. ⓘ Lizenz · Sicherheit

Safeguards to list in one place (each is in code; the page names the file):
- secrets and connection passwords encrypted at rest under the instance key (`utils/encryption.ts`), never returned by an API (`hasPassword`);
- the recovery-key gate: backups carry credentials but not the key (`backup/recoveryKey.ts`, `RecoveryKeyGate`);
- every `/api` response `Cache-Control: no-store` by default (`index.ts`, `apiNoStore.test.ts`);
- outbound calls only through the external-services catalogue with admin switches and the internet master switch (`externalServices/catalogue.ts`); private network targets refused for ordinary accounts (`egress/privateTargets.ts`);
- per-use confirmation before location data leaves (`useConsent.ts`); single-use tickets for plugin writes (`plugins/maintenance.ts`);
- privacy zones cut points before storage and before plugins (`travtrack/privacyCut.ts`, `privacyCircles.ts`); plugin coordinates rounded (`plugins/ask.ts`);
- mail auto-attach only for authenticated known senders and never into shared data (`autoAttachGuards.ts`);
- 2FA and passkeys with required user verification (`routes/auth/twoFactor.ts`, `passkeys.ts`); rate limits (`middleware/rateLimit.ts`);
- account export and deletion (`export/allDataExport.ts`, `services/account`).

### 7.4 One-time notices when a sensitive feature is switched on

A short dialog, once per account and feature (stored server-side, so it follows the account across
devices), shown when the user first enables it; "Verstanden" continues, "Mehr" opens the wiki
page. It does not replace `useConsent` (per item, location leaving) — it is the general notice
before the first use. Proposed copy:

| Feature | Text (DE) |
|---|---|
| Mail | „TravStats liest Mails aus diesem Ordner, erkennt Buchungen und bewahrt deren Original auf deinem Server auf. Absender und Betreff jeder gelesenen Mail werden protokolliert. Nichts wird weitergeschickt, außer an einen KI-Dienst, den der Server freigegeben hat." |
| Kalender | „TravStats liest Titel, Zeit und Ort deiner Termine bei jedem Suchlauf und speichert sie nicht. Nur ein Termin, der zu einem Vorschlag passt, bleibt als Beleg daran hängen. Terminorte werden nur dann an den Geocoder geschickt, wenn du das einschaltest." |
| Externe Vorschlagsquelle | „Für jeden Halt schickt TravStats Zeit, gerundete Koordinaten und Ortsnamen an {host}. Konto, Name und E-Mail gehen nie mit. Antworten werden als Vorschläge gespeichert." |
| Fotos | „TravStats speichert nur Verweise auf deine Fotos in {Dienst}, keine Bilder (außer im Import-Modus). Fotos dienen auch als Beleg für Aufenthalte." |
| Standort | „Jeder Standortpunkt wird auf deinem Server gespeichert, bis du ihn löschst. Schutzzonen werden vorher herausgeschnitten. Daraus entstehen Halte, Fahrten und Vorschläge." |

Implementation note for the package that builds it: one registry of notices beside the readiness
catalogue (same contract test: DE+EN, a resolvable wiki link), so a new sensitive source cannot
ship without its notice.

---

## 8. Open for the owner

1. Purpose keys on calendar rules and plugin answers (G1) — or stay binary?
2. Do business-purpose visits stop being shared on linked trips by default (R4)?
3. Move the incoming calendar and the plugins out of TravTrack into a "Quellen" page (G4)?
