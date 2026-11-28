# TravPlan — "Days and map" planner (design)

Status: approved approach (owner, 2026-11-28: "Ja, so wie du vorschlägst. Mach."), design doc for review.
Session: `travstats-travplan`. Branch: `feat/travplan-days-map` from `forgejo/main` (2.8.0-rc.51).

## 1. Why

The owner tried to plan Sicily by motorhome on the current planner and could not cope:

- The create wizard asks things he does not understand ("Reisetempo", "Zeitzone").
- "Reiseplan", "Programmpunkt", "Workspace" are abstract; he thinks in **days**: day 1 drive to the
  ferry port, day 2 overnight ferry, two nights at the first campsite, … a day at a campsite near
  Vesuvius, then the way home.
- A two-week trip must **show 14 days at once**; he only fills in "where do we sleep, what do we do".
- He wants a **map beside the days**, and to put a night onto the map by dragging a marker.
- Every night and every leg must take a **booking by drop**: the Booking.com mail, the flight mail, the
  ferry ticket — the same drop zone as the TravStats import. The planner places it on the right day
  or leg itself, or asks ("Is this ticket for Genoa → Palermo on 2 June?").
- It must work for every trip type (motorhome, flight + hotel, cruise) and reuse what TravStats already
  has for roadtrips, cruises and import.

Success: the owner creates the Sicily trip, sees 14 days and the map, fills in nights and activities
and drops the ferry and campsite confirmations without reading a help text.

Anti-goals (a failure even if it works): technical words in the UI (station, stage, leg, item, pace);
a second planner next to the old one; a booking moved or a booked date shifted silently; an import
that guesses wrong without saying so.

## 2. Council (2026-11-28, Codex, Gemini, Copilot; Grok failed: no credits)

All three agree: day-first, one screen with days and map, create in one step, pace and time zone out
of the form, drop anywhere with automatic matching and a question when unsure, everything else under
"Mehr". Risks they name: silent date shifts around fixed bookings, overconfident import, and
re-cluttering with three competing editors. Answers: `/home/claude/.cache/tmp/ai-council.vHNmGD/`.

## 3. Approaches

- **A — new main screen "Tage + Karte" (chosen).** One screen replaces the section strip as the
  landing view; the create flow shrinks to one step. Big, delivered in slices.
- B — clean up the current planner in place (remove fields, unfold days, drop zone instead of the
  text area). Cheaper, but keeps the section strip the owner finds confusing. Rejected.
- C — plan inside the TravStats roadtrip editor. Rejected: a plan is not travel evidence (contract
  header in `types/travplan.ts`), and the logbook editor has no ideas, bookings-to-come or variants.

## 4. The design

### 4.1 Words (UI only; the model keeps its names)

| Model | UI (DE / EN) |
|---|---|
| station | Ort / Place, its night line "Übernachtung" / "Overnight" |
| stage | Fahrt (or Fähre, Flug, Zug by mode) / Journey |
| item | Aktivität / Activity ("Was machen wir?") |
| booking | Buchung / Booking |
| plan | Reise / Trip |

"Station", "Etappe", "Programmpunkt", "Workspace", "Reisetempo" disappear from the visible copy.

### 4.2 Create — one step

Fields: **name**, **date range** (shared `DateRangeField`), **travellers**, **trip type** as three
large choices — *Wohnmobil / Auto*, *Flug + Hotel*, *Kreuzfahrt* (plus "Sonstiges") — and **budget**
(optional, collapsed). Optionally **start place** for the motorhome type (default: home place from
settings if one exists).

Dropped from the form: pace (kept `balanced` in the state), time zone (derived from the first place
with coordinates; editable later under "Mehr → Details"), currency (account default), the route-legs
step (`create/RouteLegs.tsx`) and the automatic "all nights go to the goal" (`create/routeDraft.ts`).

Trip type maps onto the existing state, no contract change:

| Type | `shape` | `vehicle` | first night line default |
|---|---|---|---|
| Wohnmobil / Auto | route | motorhome (or car) | pitch |
| Flug + Hotel | route | null | idea (hotel) |
| Kreuzfahrt | route | null | onboard |
| Sonstiges | stay | null | spontaneous |

After "Anlegen" the trip opens on the main screen with every day already listed.

### 4.3 Main screen — days and map

```
┌ Sizilien · 1.–14. Juni · 2 Pers. · Wohnmobil      [Buchung ablegen] [Mehr ▾] ┐
│ Tag 1 Mo 1.6.  🚐 Rosenheim → Genua · 690 km      │                          │
│                🛏 Genua (Stellplatz)              │   KARTE                  │
│ Tag 2 Di 2.6.  ⛴ Fähre Genua → Palermo · gebucht │   ● Genua                │
│                🛏 an Bord                          │    ╲ - - ⛴              │
│ Tag 3 Mi 3.6.  🛏 Camping Palermo · 2 Nächte       │       ● Palermo          │
│ Tag 4 Do 4.6.  + Was machen wir?                  │                          │
│ Tag 5 Fr 5.6.  🛏 noch offen  [+ Übernachtung]     │                          │
│ …                                                 │                          │
│ Tag 14 So      🏠 Heimreise                        │                          │
└────────────────────────────────────────────────────────────────────────────────┘
```

- **Every calendar day is a row from the start**, also empty ones (no folding of quiet days by
  default). A trip of N calendar days has N rows and N−1 nights; the last row is the way home.
- A row shows at most three lines: the journey that day (mode icon, from → to, figures or
  "nicht gemessen"), the night ("Übernachtung: Ort" / "noch offen" / "an Bord"), and activities.
  Booked things carry a "gebucht" badge; open placeholders a "noch buchen" badge.
- A night that lasts several days is one block spanning its rows (night count with the existing
  `NightStepper`).
- **iPad landscape (1366)**: days left ~55 %, map right ~45 %, map sticky. **Portrait (820)**: map on
  top (~38 % height, collapsible and expandable to full screen), days below. Phone is not a target
  (CLAUDE.md: the web build is drawn for iPads).
- Selecting a row highlights its place on the map and the reverse; the existing `RouteMap` grouping
  and numbering stays.
- Everything else (Budget, Packliste, Ideen, Aufgaben, Mitreisende, Dokumente, Details, Übergabe ins
  Logbuch, KI) moves under **"Mehr"** — reachable, not a competing strip.

### 4.4 Adding and changing nights and stops

- On a day row: **"+ Übernachtung"** (where we sleep from this day) and **"+ Was machen wir?"**
  (activity, quick stops shopping/fuel/meal/service as today).
- "+ Übernachtung" opens a place search (existing `PlacePicker`; for the motorhome type with the
  campsite suggestions of `NightSuggestions`) and creates a place with one night starting that day.
  Internally this is `insertStop` at the right route position, so journeys are wired as today
  (ferry round-trip logic included).
- **On the map**: long-press / click on an empty spot → "Hier übernachten?" with the reverse-geocoded
  name → picks the day (default: the first open night). Dragging an existing night marker moves that
  place (coordinates and name) and clears the journey figures for re-measuring; it never changes
  dates. Tap remains the equal alternative to drag (touch, accessibility).
- **Dates follow the nights**: more or fewer nights shift the flexible places after it. A booked or
  pinned date never moves silently: the existing "fixed after" check (`route/nightStep.ts`) asks first
  and offers undo.
- An overnight ferry or night train occupies exactly one night ("an Bord"); arrival is the next day.

### 4.5 Drop a booking anywhere

- One drop component built on the TravStats import (`components/import/EmailImportTab.tsx`: file,
  .eml, PDF, pasted text, AI notice) replaces the text area of `ImportPanel.tsx`.
- **Targets**: the header button "Buchung ablegen" (global), and each day row, night line and journey
  line (contextual). Click opens the same drop zone with file picker and paste.
- **Matching** (frontend, pure function, tested): the parsed booking's dates, places, mode and
  reference number are scored against nights (check-in day, place distance) and journeys (depart day,
  from/to ports, mode). A contextual drop is a strong hint, never an override of the ticket's own
  date.
  - one clear match → assign it (stage `bookingId` / night `booked`), file the document, set the
    journey's mode and times from the booking, toast "Fähre Genua → Palermo, 2.–3. Juni zugeordnet ·
    Rückgängig";
  - uncertain → one question with the best candidate and alternatives: "Gehört das zur Fähre Genua →
    Palermo am 2. Juni?" [Ja] [Anderer Abschnitt] [Neu anlegen] [Später];
  - no match → offer to create the night or journey on its dates.
  - Several bookings in one document (package) are matched one by one; an existing booking with the
    same reference is a duplicate and is offered as "aktualisieren".
- Existing placeholder matching (`PlaceholderMatchDialog`) is kept as one candidate source.
- **Ferry tickets**: today detection never answers "ferry"; a drop on a ferry journey reads it as a
  ferry (`domain=ferry`) — that is the existing rule ("read only on request") applied by context.

### 4.6 Trip types on the same screen

- Motorhome / car: as above, campsite suggestions, drive legs, daily driving amount when the vehicle
  limit lands (server item 3 below).
- Flight + hotel: the first journey is a flight; nights are hotels; drop of flight/hotel mails.
- Cruise: nights "an Bord"; port days show the port as the day's place, sea days "Seetag". The
  display borrows from `components/Cruise/` (day cards), the data stays plan stations with onboard
  nights. A full cruise itinerary import is a later slice.

### 4.7 Reuse and removal

Reuse: `days/*` (day plan, item line, quick stop, idea picker), `route/*` (insertStop, NightStepper,
RouteMap, NightSuggestions, StationEditor as the "Ort" detail sheet), `bookingDrafts.ts`,
`ferryDrafts.ts`, `PlaceholderMatchDialog`, `components/import/EmailImportTab.tsx` (drop zone),
`components/Roadtrips/StationCampsites.tsx` and `PassPlacePicker.tsx` where they fit.

Remove from the main path: the section strip as landing (sections stay reachable under "Mehr"),
`create/RouteLegs.tsx` and the second wizard step, the pace and time-zone fields, the import text area.

## 5. Slices (each one testable by the owner)

1. **Create + days + map**: one-step create with trip type; main screen with all days and the map
   side by side; "+ Übernachtung" per day; "Mehr" menu; new words.
2. **Drop a booking**: shared drop zone, matcher, question dialog, contextual drop on rows.
3. **Map editing**: drag a night marker, "Hier übernachten" on the map.
4. **Cruise days** (port/sea day display) and polish after the owner's test.

## 6. Constraints

- Contract unchanged for slices 1–3 (all in the existing `PlanState` and operations). If matching
  needs a server field, it goes to `travstats-coordinator` by message; only it changes the contract.
- Server items already with the coordinator stay there: routing out of the box, schedule for unrouted
  drives, vehicle daily limit, quieter packing card (plan doc part 1, "Open for the server").
- No third-party transfer without the owner's OK (reverse geocoding for a map click uses the
  instance's own geocoder, which is the existing public-data service under its switch).
- Repo guards: DE/EN parity, no raw `<button>`/date inputs, shared components (DateRangeField,
  Banner, toast.undoable, Icon set instead of emoji), 800-line limit, act ratchet, short UI copy
  (one line + ⓘ, no long help texts).
- Every behaviour change ships with a test; the matcher and the day grid are pure and unit-tested;
  layout and map get a browser look at 1366 and 820.

## 7. Calls made after the builder check (designer's calls, owner may overrule)

1. **"+ Übernachtung" on an empty day.** Places keep getting their dates from the nights before them
   ("dates follow the nights"). Only when the new place would otherwise start earlier than the day it
   was added on does it get `pinnedDay` = that day; the days in between stay "noch offen" (the
   schedule already reports the gap). When the gap is filled later and the place would land on its
   pinned day anyway, the pin is released. Adding on the first open day therefore never pins.
2. **Trip type.** Stored in `PlanState.tripType` (coordinator, `feat/travplan-triptype` @ 8a70d3b38,
   ships with rc.52; set on create and via `settings`). Old plans read null; for them the type is
   derived from the state (`vehicle` set → motorhome; first night `onboard` → cruise; first journey
   `flight` or a hotel night → flight + hotel; otherwise other).
3. **Existing plans and `shape: stay`.** The days screen is the landing view for every plan, old and
   new. A stay plan shows its days with the destination as the night; "+ Übernachtung" turns it into a
   route plan (the existing `route_settings` operation), visible and undoable.
4. **A booking's dates win.** A matched booking sets its place's nights and start (pin) from its own
   check-in/check-out. Flexible places after it move; fixed ones (booked, pinned) are never moved.
   If a fixed one is in the way, the drop shows the conflict and assigns nothing until the user picks.
   Every move is named in the toast with "Rückgängig".
5. **Start and home.** The start place is a station with 0 nights; the way home is a final journey
   back to a copy of the start (as the wizard builds today). N calendar days = N rows, N−1 nights.

## 8. Left to the builder

Exact percentages and breakpoints, icon choice from the shared set, the scoring weights of the
matcher (documented in the code with the cases they were tuned on), and where in "Mehr" each old
section lands.
