# Trip suggestions by purpose, calendar-backed (owner, 2026-12-01)

Status: **approved by the owner 2026-12-01; built on `feat/trip-suggestions-by-purpose` (P1–P4, server and web; P5 is the Companion's).** Relayed by the
Worktravel session. Builds on `2026-11-23-trip-suggestions-v2.md` (one gate, one
memory, one stream), `2026-11-23-plugins-and-calendar.md` (calendar source, rules,
plugin findings) and `2026-11-22-private-business-purpose.md` (`purpose`, purpose
catalogue).

## Owner's words (as relayed)

Business trip suggestions on, private off. A business trip is only proposed when a
calendar event or a plugin customer visit supports it. A night away from home makes
a trip; a customer visit with return home the same evening never does. Names come
from the places plus the visit type; the category is business only when all members
are.

## Measured on prod (read-only, 2026-12-01)

`tripSuggestionsEnabled` is off; dense TravTrack points June to December 2026; one
CalDAV source and **0 `calendar_rules`**; the engine made 3 TravTrack `new_trip`
suggestions Sep to Nov, all dismissed.

## What already exists

| Piece | State (forgejo/main) |
|---|---|
| One master switch `user_settings.trip_suggestions_enabled` (default `true`), read by engine A, the TravTrack sweep (B), the stream and the accept/reject routes | built (v2) |
| Away periods from TravTrack: `away` day = more than half of ground fixes > `AWAY_KM` (50 km) from the **confirmed** residence; a run needs 2 days or one away night; no confirmed residence means nothing is inferred | built (`locationEvidence/trips/awayPeriods.ts`) |
| Engine A absences from entries; `IMPLIED_NIGHT_KM` (150 km) lets two away days imply a night | built (`shared/tripSuggestionRules.ts`) |
| `purpose` on entries; a proposal is `purpose: "business"` when **all** members are business and accepting sets `category = business` | built (`proposals.ts`, `accept.ts`) |
| `calendar_sources`, `calendar_rules` (calendar or keyword rule gives purpose + name template), `evidence.calendar` and `suggestedPurpose` on TravTrack visit findings; plugin findings carry `suggestedPurposeFrom = plugin:<id>` | built |
| Rejection memory, quiet days, one stream capped at 3 cards | built |

**Not built:** per-purpose switches; any rule that a proposal needs evidence;
evidence at trip level (calendar/plugin evidence is on place-visit findings, the
trip engines never read it); trip names from places and visit type (a trip proposal
today carries a destination, no name); a day-visit exclusion stricter than the
generic night rule; the incidental-visit carve-out for the "all business" test.

## Recommendation

### 1. Settings: one object, independent per purpose

`user_settings.trip_suggestion_purposes` JSON NULL:

```
{ "business": { "enabled": bool, "requireEvidence": bool },
  "private":  { "enabled": bool } }
```

- The master `tripSuggestionsEnabled` stays the outer gate (off = everything off,
  unchanged). The purpose switches only narrow inside it.
- **Defaults.** A new account has the object null, which reads as both off. The
  settings row offers business only once the account has a work setup (an enabled
  calendar source with a business rule, or an enabled plugin) and says what is
  missing ("Kalenderregel für Arbeit fehlt"). Nothing turns on by itself.
- **Existing accounts keep today's behaviour.** The migration writes an explicit
  object from the master: `{business:{enabled: master, requireEvidence:false},
  private:{enabled: master}}`. No account loses or gains cards by the upgrade.
- Owner's prod: master on, `business {enabled, requireEvidence:true}`,
  `private {enabled:false}`. A settings change, not a code default.
- A candidate's class: **business** when it has business evidence (below) or all
  its anchor members are business; everything else, unknown purpose included, is
  **private**. "Private off" therefore drops every candidate without business backing.
- Switching a purpose off hides its cards (never deletes), exactly like the master:
  pending TravTrack trip rows and decisions stay; back on shows them again.
- Cards are never silently missing: `/count` and `GET /trip-suggestions` carry
  `hidden: { business, private, noEvidence }` so the settings page can say
  "3 Vorschläge ohne Kalender-Beleg nicht angezeigt".

### 2. Evidence rule (business)

- **Evidence** is one of: a TravTrack visit finding (pending, accepted or
  rejected) whose `evidence.calendar` matched an event whose rule gave
  `purpose = business`; a plugin finding with `suggestedPurpose = business`
  (`suggestedPurposeFrom = plugin:<id>`); or an accepted place visit that kept
  either provenance. To verify in the build: an accepted visit must keep an
  `evidenceKind` (calendar/plugin); where it does not today, the accept path writes it.
- A matched event **without** a business rule is not business evidence (calendar
  spec: no rule, no purpose; abstention is a result). **Prod has 0 rules, so
  business suggestions stay empty until one rule exists** ("Kalender Arbeit ->
  geschäftlich"). That is the one setup step to hand the owner.
- **Run level, not majority.** A business candidate needs at least one evidenced
  visit on a day inside the away run (± 1 day at the edges: a customer visit often
  starts the morning of departure). Majority voting is cut: eight days with one
  customer day is still a business trip with evidence.
- No evidence and `requireEvidence = true`: no business card; the run is offered
  as private only if the private switch is on. With the owner's settings it makes
  no suggestion.
- Entries the Worktravel import wrote with `purpose = business` are data, not
  evidence (open question 2).

### 3. Trip vs day visit

- A **trip needs a night away**: a stay/hotel night, a night train or red-eye
  entry, or TravTrack's own overnight (last fix of day D and first of D+1 both
  more than `AWAY_KM` from that day's confirmed residence). A customer visit with
  return home the same evening has no away night and stays a **place visit** (the
  existing visit suggestion), never a trip.
- For the business class the night must be **backed** (stay entry or two away
  fixes): `IMPLIED_NIGHT_KM` inference is off, because a customer 90 km away visited
  on consecutive days from home is exactly the owner's day-visit case. Unknown days
  (no fix, no confirmed residence) never join a run (existing rule, kept).
- Home is the residence **period** valid that day, never the airport.

### 4. Naming and category

- Name built at proposal time and stored with the suggestion:
  `Dienstreise {places}: {type}` (EN `Business trip {places}: {type}`) for the
  business class; private keeps today's name.
- `{places}`: distinct places of the evidenced and anchor visits, chronological,
  joined with " – ", at most 3 then "+N". Each is shown as its **town** (matches the
  owner's example: Bad Hindelang – Sonthofen – Landeck). The customer's name goes on
  the card's detail line, not into the trip name (employer data stays out of titles
  that reach exports and shares). Open question 1.
- `{type}`: the visit type of the evidenced visits, from the calendar keyword rule
  (`{titleAfterToken}`) or the plugin's visit-type code label. Most frequent first,
  at most 2 joined with "/", omitted when none. Name capped at 80 characters;
  editable in the accept dialog as today.
- **Category.** `business` only when **all anchor members** are business. Anchor
  members: stays, transport entries and evidenced customer visits. **Incidental
  visits** (place categories restaurant, shop, fuel, cafe, parking) are private and
  **do not break** the all-business test; they keep their own purpose. A trip with a
  private anchor member (a leisure night appended) is **mixed**: proposed under the
  business switch because it has evidence, `purpose` omitted, category left to the
  user, flagged `mixed`. Splitting a run into two trips is cut (no reliable boundary).
- Customer places count as business: accepting writes `purpose = business` on
  evidenced visits (already so for calendar/plugin accepts); a visit without
  evidence stays null.

## Contract (additive; minimum server version: the build that ships it)

- Settings: `tripSuggestions.purposes` `{ business: { enabled, requireEvidence },
  private: { enabled } }` on the existing settings route. An older app does not
  send it and leaves it unchanged.
- `TripSuggestion` gains `name?: string`, `evidence?: { calendar: number, plugin:
  number }`, `visitTypes?: string[]`, `mixed?: true`. `purpose?: "business"` keeps
  its meaning (all anchor members business).
- `GET /trip-suggestions` and `/count`: `hidden?: { business, private, noEvidence }`.
  `/count` itself counts shown cards only.
- Accept: optional `name`, falling back to the suggested one.
- No field is removed or renamed.

## Build plan

| Phase | What | Test that fails without it |
|---|---|---|
| P1 | Settings column + migration (existing accounts explicit from master), purpose gate in A, B and stream, `hidden` counts, settings UI DE/EN | "private off drops an unevidenced run"; "migration keeps the cards of an account with master on"; "a new account sees none" |
| P2 | Trip-level evidence (visit findings, accepted-visit provenance), `requireEvidence`, no-rule hint | "a business candidate without a business-ruled event makes no card"; "an event without a rule is not evidence" |
| P3 | Night rule for the business class | "a customer 90 km away on three consecutive days from home makes no trip"; "a hotel night between two customer days makes one" |
| P4 | Name builder, anchor/incidental split, accept `name` | truth table: dedupe order, max 3 + N, type pick, a restaurant does not block `category=business`, a mixed trip omits the category |
| P5 | Companion: show name, evidence, mixed (additive) and the settings | companion side |

## Council

Codex was at its usage limit until 19:27; Gemini, started alone, returned no answer
(free-tier quota, killed after ten minutes). **This recommendation has no second
opinion.** It is my own critique of the first draft: majority voting and "unsupported
falls to the private switch" were replaced, implied nights switched off for business,
and the all-members test narrowed to anchor members.

## Open for the owner

1. **Towns or customer names in the trip name?** Recommended: towns (your example),
   customer name only on the card.
2. **Does an imported business entry count as evidence?** Recommended: no; the 120
   imported work trips exist already, new suggestions need a calendar event or
   plugin visit.
3. **A mixed trip (customer days plus a private leisure night): suggest it with a
   "mixed" flag, or not at all?** Recommended: suggest, no category preset.

## Decisions (owner, 2026-12-01)

1. **Towns in the title, customer names on the card only.** The name carries the
   visit towns and the visit type; `customers` travels beside it for the card.
2. **Imported business entries are NOT evidence.** They can still make a candidate
   business through its anchor members, but never satisfy `requireEvidence`.
3. **A mixed trip is suggested as "gemischt"**, under the business switch, with
   `mixed: true` and no `purpose`, so accepting presets no category.

## As built (2026-12-01) — where the build had to choose

- **Visit type = the keyword rule's token** ("WAR" of "WAR: Musterfirma"), not
  `{titleAfterToken}`: in the rule examples the text after the token is the
  customer, and a customer must never reach the title (decision 1). Stored as
  `evidence.calendar.visitType` on new findings; older findings carry none.
- **Plugins have no visit-type field** in contract v1, so a plugin-backed visit
  contributes no type. Adding one is a contract change for later.
- **Unknown purpose is "not business" for the category test**: an evidenced run whose
  hotel has no purpose is `mixed` (section 1: unknown counts as private). Only when
  every anchor member is business is it `purpose: business`.
- **Town of a visit**: its place's city, else the TravTrack city cache for its
  0.01° cell; no geocoder is asked. No town known: the name is "Dienstreise: WAR".
- **TravTrack questions** carry the decoration as `trip.purpose` on
  `GET /location-suggestions`; the web prefills the name from it. Accepting a
  TravTrack question as a new trip sets `category = business` when the fresh verdict says `purpose: business` (a mixed one never).
- **Backed nights from TravTrack** are stored on new and grown questions
  (`evidence.nights`); a question of an older build has none and so cannot be a
  business trip until the nightly sweep rewrites it.
- **Migration** also gives every user without a `user_settings` row one (`data = {}`),
  so no existing account reads the new NULL as "both off".
- **Calendar rule UI** already existed (Settings → Calendar → rules: kind
  "calendar", purpose "geschäftlich"); nothing new was needed there.

