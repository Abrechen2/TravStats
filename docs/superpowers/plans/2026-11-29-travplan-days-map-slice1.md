# TravPlan days-and-map, slice 1 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps use checkbox (`- [ ]`) syntax.

**Goal:** One-step create with trip type, and a landing screen that lists every day of the trip next to the map, with "+ Übernachtung" on every open day.

**Architecture:** Frontend only (TravPlan). Pure helpers (`tripType.ts`, `addNight.ts`) decide the state; components render them. The section strip goes into the "Mehr" menu; the days screen is the landing view.

**Tech Stack:** React 18, TypeScript, Vitest + Testing Library, MapLibre (existing `RouteMap`).

**Spec:** `docs/superpowers/specs/2026-11-28-travplan-days-and-map-design.md` (§4.1–4.4, §4.7, §7)

## Global Constraints

- Contract: uses `PlanState.tripType` from `feat/travplan-triptype` (merged into this branch); nothing else changes server-side.
- UI words: no "Station", "Etappe", "Programmpunkt", "Workspace", "Reisetempo" in visible DE copy.
- DE/EN parity, ui `Button` only (no raw `<button>`), shared `DateRangeField`, short copy (one line), 800-line limit, act ratchet, eslint max-warnings 0, prettier.
- iPad: landscape 1366 two columns (days ~55 %, map ~45 %, map sticky), portrait 820 map on top (~38 vh) and days below.
- No third-party transfer without the owner's OK (the browser look uses the preview DB only; no new external calls).

## Review Focus

1. A plan with no dates → the empty state with "Reisedaten setzen" stays (test in Task 4).
2. "+ Übernachtung" on a day after the trip's last night must not push the night past the end day → nights clamped (Task 2).
3. A plan with no stations (stay/other or old plan) → days still render; "+ Übernachtung" switches it to a route visibly (Task 2 op list starts with `route_settings`).
4. Old plans with `tripType: null` → derived type, no crash on missing field (`undefined` from older servers too) (Task 1).
5. Remote member view → no create, map still shows; "Mehr" hides the owner's sections as today (Task 5).

---

### Task 1: Trip type

**Files:** Create `frontend/src/pages/TravPlan/create/tripType.ts`; Test `create/__tests__/tripType.test.ts`

**Interfaces — Produces:**
- `type TripType = NonNullable<PlanState["tripType"]>`
- `TRIP_TYPES: TripType[]` = `["motorhome", "flight_hotel", "cruise", "other"]`
- `effectiveTripType(state: PlanState): TripType` — stored value, else derived: vehicle → motorhome; first station night `onboard` → cruise; a stage `flight` or a hotel booking → flight_hotel; else other.
- `firstNightKind(type: TripType): PlanNight["kind"]` — motorhome `pitch`, flight_hotel `idea`, cruise `onboard`, other `spontaneous`.

- [ ] Tests: stored wins; each derivation; `tripType` undefined treated as null; firstNightKind table.
- [ ] Implement, run `npx vitest --run src/pages/TravPlan/create`, commit.

### Task 2: Add a night on a day

**Files:** Create `route/addNight.ts`; Test `route/__tests__/addNight.test.ts`

**Interfaces — Consumes:** `insertStop(state, index, place)`, `newStation`, schedule rows `{stationId, arriveDay, departDay}`.
**Produces:** `addNightOps(state: PlanState, schedule: RouteSchedule | undefined, day: string, place: PlanPlace, nights: number, kind: PlanNight["kind"], lastDay: string): PlanOperation[]`

Rules (spec §7.1, §7.3):
- No stations: `route_settings {shape:"route"}` first (if shape is stay), then the station alone (pinned to `day` if it is not the start day).
- Index = last station whose `arriveDay <= day`; none → insert first (index −1 means "put at 0": use `move_station` to 0).
- The new station's `nights = min(nights, daysBetween(day, lastDay))`, `night = {kind}` (`idea` → `{kind:"idea", candidates: []}`), `pinnedDay = day` when the station at index departs earlier than `day` or its departDay is null; else null.
- Uses `insertStop` for the wiring; replaces its station upsert with the adjusted station.

- [ ] Tests: insert into a gap after Palermo pins day 9; on the first open day no pin; clamp at the end; empty plan → route_settings + station; idea night carries `candidates: []`.
- [ ] Implement, run, commit.

### Task 3: One-step create

**Files:** Rewrite `PlanCreate.tsx` (same export `PlanCreate({onClose, onCreated})`); delete `create/RouteLegs.tsx`, `create/routeDraft.ts` and its test; rewrite `__tests__/PlanCreate.test.tsx`; i18n `create.*`.

Fields: name (required), `DateRangeField` (required), trip type as four large ui `Button`s (`aria-pressed`), travellers (number input, min 1), start place (`PlacePicker`, optional, shown for all types except other), budget (optional number).
On "Reise anlegen": `travplanApi.create(name, {destination: start?.name ?? "", startDay, endDay, travelers, tripType, budget, currency: currencyForCountry(start?.country) ?? "EUR", timezone: start?.zone ?? null, latitude/longitude: start ?? null})`; if type ≠ other → `route_settings {shape:"route", vehicle: motorhome ? {kind:"motorhome", …nulls} : null}`; if start → upsert start station (0 nights, night spontaneous) and home copy (0 nights, same place, title start.name), no stage. A failure after the plan exists keeps `made` (no second plan), as today.

- [ ] Tests: create posts the fields above (no pace/timezone inputs exist); motorhome writes route_settings with vehicle and two stations; other writes neither; button disabled without name/dates; failure shows the error and a retry does not create twice.
- [ ] Implement, run, commit.

### Task 4: Every day, with "+ Übernachtung"

**Files:** Modify `days/DayPlanSection.tsx`, `days/dayPlan.ts` (drop `foldQuietDays` and its tests); Create `days/AddNightDialog.tsx`; Tests `days/__tests__/DayPlanSection.test.tsx`, `days/__tests__/AddNightDialog.test.tsx`.

- Each day is its own card (no folding). Night line: station title + "n Nächte"/"Nacht i/n", "an Bord" for onboard; open night (not last day) → "noch offen" + Button "+ Übernachtung"; last day → "Heimreise".
- `AddNightDialog({day, dayNumber, ctx, onClose})`: `PlacePicker` + nights −/+ (default 1, min 1); on pick runs `addNightOps` sequentially through `ctx.mutate`, stops at the first false, closes on success; kind from `firstNightKind(effectiveTripType(state))`.
- Keeps the existing pieces per day (legs with edit, items, quick stop, idea picker, tasks, bookings).

- [ ] Tests: 14-day plan renders 14 day cards; open day shows the button, last day "Heimreise"; dialog pick calls mutate with the ops of Task 2; no-dates empty state unchanged.
- [ ] Implement, run, commit.

### Task 5: Days beside the map, sections under "Mehr", new words

**Files:** Create `days/DaysAndMap.tsx`; Modify `PlanContent.tsx` (strip → menu entries; header button "Buchung ablegen" → `/import` for now), `DayPlanSection.tsx` (selection), i18n DE/EN.

- Grid: `lg:grid-cols-[11fr_9fr]`, map column `position: sticky; top` with height `calc(100vh - header)`; below `lg` the map sits on top at `38vh`. WebGL2 probe as in `RouteSection`; without it the map column shows the existing notice.
- Selection: clicking a day card sets `selectedId` = that day's night station; a marker click scrolls the first day of that station into view and selects it.
- Menu entries: overview, workspace ("Orte & Fahrten"), import ("Buchungen einlesen"), packing, budget, transfer, handover, actual, ai — remote rules unchanged. The strip `<nav>` is removed; a non-days section shows a "← Tage" link.
- Words DE: `sections.workspace` "Orte & Fahrten", `newItem` "Neue Aktivität", "Programmpunkt" → "Aktivität" everywhere in DE copy; EN mirrors ("Places & journeys", "Activity").

- [ ] Tests: PlanContent shows no strip, menu lists the sections; `DaysAndMap` passes selectedId to the map mock; locale parity test green; grep shows no "Programmpunkt"/"Reisetempo" in de/travplan.json visible strings.
- [ ] Implement, run TravPlan tests, commit.

### Task 6: Verify and hand over

- [ ] `npx tsc --noEmit && npm run lint && npx vitest --run src/pages/TravPlan src/i18n` green; `npm run check:size` from root.
- [ ] Browser look on the preview (backend :3540, vite :5180) at 1366×1024 and 820×1180: create Sicily, 14 days, add a night on day 9, map beside.
- [ ] One Codex review of the branch diff; fix P1/P2.
- [ ] Push to forgejo; report to the owner (German, short) with screenshots.
