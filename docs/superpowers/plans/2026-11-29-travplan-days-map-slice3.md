# TravPlan days and map — slice 3: edit on the map

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans. Steps use `- [ ]`.

**Goal:** A night's marker can be dragged to another place, and a tap on the map offers
"Hier übernachten" for an open day.

**Architecture:** The map reports raw coordinates (`onMove`, `onPick`); the days screen turns them
into named places with the instance geocoder (`/geo/reverse-places`, the existing public-data
service under its switch, spec §6) and writes existing operations. Contract unchanged.

**Spec:** `docs/superpowers/specs/2026-11-28-travplan-days-and-map-design.md` §4.3, §4.4, §5.3.

## Global Constraints

- Same as slice 2: DE/EN parity, ui components, no `\d+px`, short copy, act ratchet, 800 lines.
- A fixed night (booked, start, the way home, handed over) is never draggable.
- A geocoder that is off or degraded is said so in the dialog; nothing is written.

## Review Focus

1. Reverse lookup degraded or empty → the reason, no write.
2. A dragged marker that is not picked (dialog cancelled) snaps back (the map draws from state).
3. Tap with no open day left → a short note instead of a dialog with nothing to do.
4. The picked place's time zone: resolved from the plan's place search (nearest hit within
   10 km); otherwise `zone: null`, which the plan already accepts.
5. Marker click still selects (no move on a plain click).

---

### Task 1: `route/nearbyPlaces.ts`

**Produces:** `nearbyPlaces(lat, lon, language): Promise<{ places: PlanPlace[]; degraded: boolean }>`
and `resolvePlace(place, language): Promise<PlanPlace>` (zone from `travplanApi.places` nearest hit
within 10 km, else the place unchanged; a failing search keeps the place).

- [ ] Tests: maps reverse hits to `PlanPlace` (country upper-case, `ref` geo from `externalRef`);
      degraded passes through; resolve takes the near hit's zone and ignores a far one.

### Task 2: RouteMap `onMove` / `onPick`

`RouteMap` props: `onMove?(stationId, {lat, lon})`, `movable?(station): boolean`,
`onPick?({lat, lon})`. Draggable markers only where `movable` says so; a map click calls `onPick`.

### Task 3: `days/MapPlaceDialog.tsx` and the wiring in `DaysAndMap`

- Move: "{{place}} verschieben" — the nearby places as buttons; a pick writes the station with the
  new place and title (`upsert stations`, one undo).
- Night: "Hier übernachten" — nearby places + nights; day = the selected day when it is open, else
  the first open day; writes `addNightOps`. No open day → note "Alle Nächte sind verplant."
- [ ] Component test: a move writes the new place; a pick on an open day writes the night; a
      degraded lookup shows the reason.
- [ ] Browser look at 1366/820.

### Task 4: finish

- [ ] Gates, Codex review, push, report.
