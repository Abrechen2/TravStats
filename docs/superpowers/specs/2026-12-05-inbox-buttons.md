# Inbox: "Alle anzeigen", bulk answers on the whole set, calendar strip, button copy

Owner feedback 2026-12-05 on the inbox's trip suggestions. Branch
`feat/inbox-trip-suggestions-ux`.

## What each button does (found in the code) and what it is called now

| Button (old DE) | What it stores | Comes back? | Teaches the engine? | New label DE / EN |
|---|---|---|---|---|
| Später in diesem Besuch | Nothing. A key in the page's React state (`deferred` in `InboxWorkspace.tsx`). | Yes, on the next load of the inbox page. | No. | Vorerst ausblenden / Hide for now — hint: "Bis du den Posteingang neu öffnest. Es wird nichts gespeichert." |
| Abbrechen (trip editor) | Nothing. Closes the edit form (`setEditing(false)` in `TripProposalCard.tsx`); the quick accept buttons show instead. | The card never left. | No. | Bearbeiten schließen / Close editor — hint (title): "Verwirft nur die Änderungen hier. Der Vorschlag bleibt offen." |
| Das ist keine gemeinsame Reise (new trip) | `POST /trip-suggestions/:id/dismiss` → a `trip_suggestion_decisions` row, `status: dismissed`, with its days and home signature. | Only if a later candidate over those days grows past twice the length (after the quiet period, flagged "erweitert"), or after "Abgelehnte zurücksetzen". | Yes: the rejection memory mutes EVERY trip suggestion overlapping those days, not only this one. | Keine Reise – nicht mehr fragen / Not a trip – don't ask again |
| Gehört nicht zu dieser Reise (assign) | Same dismissal row (trip family). | Same rule as above. | Yes, same: the days are muted for all trip-family cards. | Nicht zuordnen – nicht mehr fragen / Don't attach – don't ask again |
| Reise so beibehalten (extend) | Same dismissal row (trip family). | Same rule as above. | Yes, same. | Reise so lassen – nicht mehr fragen / Keep trip as is – don't ask again |
| Kein Besuch an diesem Ort (place visit) | Dismissal row of the place family: per place and days. | Same growth rule, per place; or the reset. | Yes, for this place over these days. | Kein Ortsbesuch – nicht mehr fragen / No place visit – don't ask again |

The three trip dismissals share one hint: "Diese Tage werden nicht mehr vorgeschlagen, erst wieder bei
doppelt so langem Zeitraum." The place one: "Dieser Ort wird für diese Tage nicht mehr vorgeschlagen."
"Besuch" now means only a place visit ("Ortsbesuch"); the inbox's page visit is no longer called that.

## "Alle anzeigen" and the bulk answers

- The stream still opens at most three cards. `GET /trip-suggestions?all=1` and
  `GET /location-suggestions?all=1` list every candidate the merge keeps; the inbox loads them with
  `?all=1` in its URL ("Alle anzeigen (N)", then a count per month).
- The bulk bar names what it acts on ("Gilt für die N gefilterten Einträge: …"), follows the kind
  filter, and warns while only part of the trip suggestions is loaded.
- "Alle annehmen" is offered only for the kinds the server accepts without input (flight updates,
  GPS stays with a place). Trip suggestions need a name and a member selection, so for them only
  "Alle ablehnen" exists, and the bar says why.
- A bulk rejection of trip suggestions is undoable right afterwards:
  `POST /trip-suggestions/dismissals/undo { ids }` forgets exactly those engine decisions.

## Noise rule, measured on the owner's account (prod copy, 2026-12-04)

The engine's candidates without the purpose gate: 52 (31 assign, 19 extend, 2 new trips, no
TravTrack question pending), all from 2006–2024. 47 of them only link place visits to a trip that
ended more than a year ago. Rule `isOlderLink` (`services/tripSuggestions/stream.ts`): such a card
never takes an open slot or the badge; it is counted (`older`) and listed only by "Alle anzeigen".
New trips and links carrying a flight, stay or tour stay in the stream at any age. The 32 the owner
saw are a subset of the 52 (the purpose gate only removes), so at most 5 of them stay open. Which
of the 32 were calendar-backed could not be measured offline: the business backing needs the live
iCloud read, whose credentials stay on the server.

Not built, measured as not worth it: one card per target trip merged 1 of 52.

## Contract for the Companion (additive, servers after 2.8.0-rc.65)

- `GET /trip-suggestions?all=1`: no cap; `data.older` (int) counts the older links; each such
  suggestion carries `older: true`. Without `all`, unchanged plus `older`.
- Per suggestion, optional `calendarDays: [{ day, events: [{ title, calendar, allDay, from, until }],
  more, visits: [{ key, domain, label }] }]` — calendar-backed cards only, when the server's
  evidence cache covers the span; at most 14 days and 6 events a day (`more` counts the rest);
  `from`/`until` are local `HH:mm` in the profile zone, null for all-day. Absent means no strip
  yet, not an empty calendar. Titles come from the account's own business calendars and are never
  logged or sent to a plugin.
- `GET /location-suggestions?status=pending&all=1`: every trip question the stream keeps.
- `POST /trip-suggestions/dismissals/undo { ids: string[1..200] }` → `{ undone }`.
- `POST /inbox/bulk` results for `trips` rejections now carry `undoable: true`.
