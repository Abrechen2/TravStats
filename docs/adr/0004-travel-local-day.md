# ADR 0004 — The travel-local day

Status: **accepted**, 2026-12-05. Supersedes only ADR 0002 D4 row 3 and Q1, and
Q3 for days under the `local` rule; D1, D2, D3, D5 and D6 stand.

## Context

On a Caribbean cruise the phone showed UTC−4 while the profile said
`Europe/Berlin`. On Monday at 19:22 local time the app read "Tuesday · TODAY"
and "day 2" for five hours every evening: the day view cut at midnight of the
profile zone, the Companion counted to the profile's "today", and a trip's
status read every anchor in one zone. The owner's rule: everything is stored in
one time and converted into the zone it belongs to; where the person is decides
which day it is.

## Decision

**Storage.** A past event is a UTC instant plus its IANA zone as a second fact
(a zone cannot be re-derived: ship time, a manually set phone, tzdata changes).
A future scheduled local time is wall time plus zone. A civil date-only fact
(stay nights, stop dates, trip dates) is a date, compared through the instant
that day begins in the entry's own zone. **A day is never stored as truth**: it
is a policy applied to instants and derived by a pure function.

**The zone at an instant** is the first answer of a chain, each carrying its
source: `device` (the zone stamped on the fix, at most 6 h old) → `flight`
(departure zone in the air, arrival zone after landing) → `land` (the zone of
the coordinates, a switch needs two points 30 min apart) → `entry` (stop, stay,
trip stop) → `ship` (a sea day keeps the previous port's clock) → `carried`
(the last evidence, only inside a covering entry, at most 7 days) → `nautical`
(`Etc/GMT±N` at sea) → `home` (a dated home-zone history, UTC when empty). An
answer reads only evidence in [instant − 7 d, instant], so it never depends on
where a query started. Caps are half-open.

**Days.** `travelDay(instant)` is the date on the wall where the person is.
`dayWindows(date)` are the maximal half-open intervals mapping to that date:
a date may have several windows (the clock went back past midnight, a westward
flight across local midnight, an eastward date-line crossing) or none (a
westward date-line crossing skips it). A zone without 00:00 (Cairo's DST day)
begins the day at 01:00. "Day N of M" is date arithmetic on the stored span,
clamped, and may jump or step back once.

**Rule spans.** Which cut applies is itself data: one `cutover` per account
(before it the pre-0004 `legacy` cut: the home zone in force, UTC for country
days). Since 2.9.0-rc.2 that cutover sits at the start of history and the per-trip
`recut` spans are gone (owner, 2026-12-06): the whole history is travel-local. A rule
boundary ends the running window and starts a new one, so every instant lies in
exactly one window.

**Projections.** Projections stay rebuildable caches. The dirty queue stays
keyed by UTC day and marks D−1..D+8 for a point in D. `CountryDay` gains a
`dayRule` (`utc` | `local`) in its key and readers count distinct
(country, date). Month values follow the rule date; explored cells stay UTC
(internal, never shown as a day). Range and year windows are the union of the
windows of their dates.

**Status and counting** ("has it begun", "is it past") compare the instant the
entry's day begins in the entry's own zone with now — never the travel zone and
never a client header. A client's current zone feeds display only.

## Rejected

- A frozen per-day ledger (late uploads from a phone offline at sea would stay
  wrong; it duplicates the day-source cache).
- A monotone day that never steps back (contradicts "what the wall shows").
- A per-trip flag instead of overlay spans (not reversible without a merge).
- Switching the profile zone automatically (the profile zone stays the home
  default for anything without a place).
- Keeping ADR 0002 Q1.

## Consequences

- The pure functions live in `shared/time/travelDay.ts`, mirrored byte for byte
  in the backend and the web, and are proven by the vectors file (version 3).
- History is re-cut to local time on upgrade (owner, 2026-12-06: "weil wir das
  System ändern … damit es halt richtig ist"). Migration
  `20261206120000_travel_local_day_whole_history` moves every cutover to the start
  of history and deletes the per-trip re-cuts; `services/travtrack/travelDay/wholeHistory.ts`
  then marks every day dirty in the heavy slot, the ordinary projections re-derive,
  and `travel_day_recuts` records per account how many dates moved. Counts change
  once, which the 2.9.0 update note and the changelog say. Accounts created later
  have no legacy part.
- A Dawarich-sourced country day cannot be re-derived (positions are discarded)
  and stays `utc`.
- Zone-less fixes enter the evidence thinned to one per quarter hour, so a window
  edge they decide (a zone change inferred from position) can sit up to 15 minutes
  off the true instant. Accepted: the day is a policy on evidence, and zoned fixes
  stay exact.
