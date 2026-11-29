# Time at places ("Zeit an Orten") — plan and contract

Owner request, 2026-11-29: unique statistics about the time spent at places —
office rhythm, home, hotels, customers, the business/private budget, habits and
commute — measured from the TravTrack history, never assumed. Design source: the
AI council of 2026-11-29 (Codex answer). Branch `feat/time-at-places`, target
rc.53.

## Rules

- **Measured, never assumed.** Time counts only where the phone measured it:
  two consecutive usable fixes at most `MAX_GAP_MS` (10 min) apart. A longer gap
  splits the measured time even when the same session goes on afterwards;
  phone-off time is unknown, never "at home".
- **One home for the counting rules:** `backend/src/shared/timeAtPlaces.ts`
  (session derivation, attribution precedence, day split, abstention). The
  frontend renders figures and does not recount, so there is no mirror; the day
  of a figure arrives from the server.
- **Privacy first.** The derivation reads `readSafeTravTrack` — the best-source
  stream after the privacy cut, deletions and pauses. A privacy zone's interval
  is never reconstructed; a fixed place inside a zone measures nothing there and
  its figure abstains with `privacyZone`.
- **Abstention is a result.** A figure whose coverage is too thin is `null` with
  a reason (`noData`, `thinCoverage`, `noPlace`, `privacyZone`, `stale`), never 0.
  Every figure carries its coverage (`measuredDays` of `totalDays`) and the days
  it rests on, so the UI can say "gemessen an 212 von 230 Tagen" and link them.
- **Presence is not purpose.** Office or home presence never implies business or
  private. Purpose and customer annotate the winning interval only from evidence
  (an entry's own purpose, else its trip's category).
- **Hotel presence beside nights**, never nights × 24.
- **Additive.** Existing fixed places migrate unchanged; every new field is
  optional on the wire; old clients keep working.

## Design

### 1. Fixed places by address

Settings → TravTrack → "Feste Orte" takes an **address**. The web (and the
Companion) call `POST /travtrack/places/geocode` with the text; the server asks
the configured geocoder (catalogue service `geocoder`, infrastructure,
default-on) and answers:

- `status: "single"` — one hit (or several within 150 m of each other): saved
  after one confirmation;
- `status: "ambiguous"` — hits further apart: the user picks one;
- `status: "none"` — nothing found;
- `status: "unavailable"` — the geocoder failed (never shown as "nothing found").

Each candidate carries `address` (normalised display line), `lat`, `lon`,
`zone` (IANA, resolved from the coordinates) and `externalRef`. Coordinates stay
as an advanced fallback ("Koordinaten eingeben").

A place stores: name, `category` (`office` | `customer` | `other`) with an
optional own label (`categoryLabel`, the "custom kind"), `address`,
`externalRef`, `lat`/`lon`, `zone`, `radiusM` (new places default **75 m**,
25–2000), `window` (unchanged), `validFrom`/`validUntil` (local dates in the
place's zone, inclusive, null = open). The old `kind` stays on the wire
(`work` ⇔ `office`, `custom` ⇔ `customer`/`other`) so an installed Companion
reads and writes as before. "Zuhause" stays the derived home entry (its point is
the residence from the profile, spec 2026-11-05).

### 2. Dwell sessions (`shared/timeAtPlaces.ts`, rule version 1)

| Constant | Value | Why |
|---|---|---|
| `STOP_RADIUS_M` | 50 | the existing stop baseline |
| `MIN_DWELL_MS` | 15 min | the existing stop baseline |
| `MIN_FIXES` | 3 usable fixes | a session needs more than a pass-by |
| `MAX_GAP_MS` | 10 min | longer = not measured |
| `MAX_JOIN_GAP_MS` | 12 h | a session resumes after a silence at the same spot (overnight), the silence stays unmeasured |
| `MAX_ACCURACY_M` | 100 | coarser fixes cannot establish a session |
| exit hysteresis | 2 fixes **and** 2 min outside | one jittery fix does not end a session |

The session keeps its identity across midnight (and DST); it is stored once in
UTC, half-open `[fromAt, untilAt)`, with its measured `pieces`. A silence the
privacy cut or a deletion caused is never joined over. Two sessions never
overlap: each instant is allocated once (`allocateOnce`).

**Attribution precedence:** explicit user correction (a stop the owner named,
`travtrack_stop_places`) > a time+space matched place visit or lodging stay >
fixed-place geofence (radius + min(accuracy, radius), validity dates, window) >
unnamed stop. Two equally plausible candidates of one tier — a visit and a stay
included — leave the session unresolved (`conflict`). Home is resolved per day
of the read, so a move inside a chunk counts from its day.

**Annotations:** purpose from the winning visit/stay, else the trip's category
(`purposeFromTripCategory`), else unknown; two disagreeing visits make it
`mixed`. Customer from a `customer` fixed place.

**Day split:** measured pieces are split at local midnights of the session's
zone (the place's zone, else the coordinates' zone) — a 23 h or 25 h day stays
exact.

### 3. Storage and freshness

- `time_at_place_sessions`: one row per session — interval, pieces, zone,
  attribution tier and target ids, label, customer, purpose, trip, `fixCount`,
  `measuredMs`, `coverage`, `confidence`, `provenance` JSON, `ruleVersion`.
- `time_at_place_days`: one row per account and local day — `coveredMs`
  (measured time of the day at all), `totals` (ms per dimension key) and
  `sessionIds` per key, so a month counts distinct sessions correctly.
- `time_at_place_state`: per account rule version, input fingerprint, last run.
- Dirty protocol: the dirty-day bit `TIME_AT_PLACES_BIT = 32` (point uploads,
  deletions and source changes clear it already). Fixed-place writes clear it
  for the account at once; the nightly job compares the account fingerprint
  (fixed places, place settings, visits, stays, trips, purposes, stop names,
  rule version) and clears every day on a change.
- Rebuild: nightly `runHeavyJob("timeAtPlaces")` at 04:40, dirty ranges plus one
  day of context either side (and back to the start of any stored session that
  crosses the range), capped per run. `POST /time-at-places/rebuild` queues the
  same work for one account (202).
- Reads only aggregate stored rows and carry `freshness`
  (`builtAt`, `pendingDays`, `ruleVersion`).

### 4. Statistics

`GET /api/v1/time-at-places/stats?year=YYYY|all` (bare, ADR 0001). Each figure:
`{ value | null, reason?, coverage: { measuredDays, totalDays }, days: [..] }`.

| Figure | Content |
|---|---|
| `office` | days and hours per month and in total, typical uninterrupted block (median of the longest measured piece per office day), longest block |
| `home` | hours per month and in total |
| `hotels` | per counted stay: nights (`resolveStayTiming`), measured presence, coverage; totals |
| `customers` | total and per customer: hours, days, sessions |
| `budget` | business / private / mixed / unknown and per custom purpose (dwell time) |
| `tripPrivate` | per business trip: explicitly private dwell beside all dwell |
| `habits` | per smart list (a list with a brand rule): visits, hours, favourite branches, median revisit interval |
| `commute` | home↔office leg time, office dwell, minutes of commute per office hour |
| `recovery` | per gap between two trips: days, measured home hours, coverage |

## Contract

Bare responses; errors `{error, code}`.

### Fixed places (additive)

`FixedPlace` gains, all optional on read: `category`
(`"home"|"office"|"customer"|"other"`), `categoryLabel: string|null`,
`address: string|null`, `externalRef: string|null`, `zone: string|null`,
`validFrom: "YYYY-MM-DD"|null`, `validUntil: "YYYY-MM-DD"|null`.
`kind` keeps its values (`home|work|custom`).

`POST/PUT /travtrack/places` accept the new fields beside the old body; `kind`
may be omitted when `category` is given; a `kind` that contradicts `category`
is 400 `VALIDATION_FAILED` (field `category`). `validUntil` before `validFrom`
is 400 (field `validUntil`).

`POST /travtrack/places/geocode` `{ q: string(3..200), lang?: "de"|"en"|… }` →
200 `{ status: "single"|"ambiguous"|"none"|"unavailable", candidates: [{ address,
lat, lon, zone: string|null, externalRef: string|null }] }`. Rate-limited like
`/geo/search`. Minimum server version: the rc that ships this branch (2.8.0-rc.53).

### Time at places

`GET /time-at-places/stats?year=2026` → 200
`{ year, ruleVersion, freshness: { builtAt|null, pendingDays, ruleVersion },
coverage, office, home, hotels, customers, budget, tripPrivate, habits, commute,
recovery }` (shapes in `services/openapi/paths/timeAtPlaces.ts`).

`GET /time-at-places/years` → 200 `{ years: [{ year, count }] }`.

`POST /time-at-places/rebuild` → 202 `{ queued: true, pendingDays }`.

Tier: TravTrack `held` for reads, `on` for the rebuild; 403
`TRAVTRACK_DISABLED` like every TravTrack route.

## Phases

| Phase | Side | What | State |
|---|---|---|---|
| P1 | server | address fields, geocode endpoint, migration | this branch |
| P2 | server | shared rules, session + day tables, rebuild job | this branch |
| P3 | server | stats endpoint, OpenAPI | this branch |
| P4 | web | Feste Orte by address, page "Zeit an Orten", dashboard tiles | this branch |
| C1 | app | Feste Orte by address (geocode endpoint), new fields shown | open for Companion |
| C2 | app | read-only "Zeit an Orten" summary | open for Companion |

## Open

- A fixed place's weekly window and validity dates classify a whole session by
  its midpoint (window) and start day (validity); a session crossing closing
  time or the last valid day is not split. Splitting would need sessions that
  change attribution mid-way (Codex review, P2, left for the owner).

- Travel time in the budget: P1–P4 count dwell sessions; legs between sessions
  enter only the commute figure.
- A second home ("Zuhause" as an address row) would need a `home` category row
  beside the derived one; not built.
