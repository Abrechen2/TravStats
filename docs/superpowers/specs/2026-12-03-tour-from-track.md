# Tour from track — "this was a motorcycle tour" (concept, 2026-12-03)

Status: concept only, no code. Owner idea 2026-12-03. Read against forgejo/main.

## 1. What exists

- **"Als Roadtrip uebernehmen"** (rc46 extras A): `services/travtrack/roadtrip/preview.ts`
  builds stations (stops >= 15 min, plus first/last fix) and legs (recorded fixes,
  gaps as dashed estimated chords) from a recorded span; `POST /roadtrips` takes
  `trackSpan` and stores `trip_routes.track_from_day` / `track_to_day`. Stops become
  stations of the route, not visits. Granularity is whole days.
- **Tour model**: `trip_routes` with `kind = tour`, `vehicle`, `vehicleName`,
  `tour_date`, `tour_start_minute` (`services/tour/tourDay.ts`), standalone allowed
  (tripId null). `trip_route_tracks` holds source (gpx | dawarich), geometry,
  `segment_starts`, `cumulative_km`; `tourLegs.ts` + `tracks/adoptTrack.ts` cut a leg
  out of a stored track by anchor coordinates.
- **TravTrack legs**: `services/travtrack/legs` (modes incl. no motorcycle; `setMode.ts`
  stores a manual correction bound to a time span, applies to every leg it covers by
  more than half), `stops.ts` (dwell = STEP_M/STOP_MS rule), stop naming/places.
- **Home / away**: `locationEvidence/trips/awayPeriods.ts` (days away > 50 km from the
  confirmed residence; day granularity, needs two days or a night), `loadHomePeriods`.
- Rules: track alone never makes a visit; explicit trips only when declared; journey
  questions are opt-in, unanswered segments are inferred (car default).

Gaps: no motorcycle leg mode; a tour cannot be cut by time (only whole days); away
detection ignores same-day round trips; no "leave home -> back home" excursion finder.

## 2. Options

**A. "Tour aus Track" on a range.** In the day/range view the user taps "Tour aus Track",
gets start/end pickers pre-filled by the nearest home-leave and home-return fix (or
the longest standstill), picks vehicle. Stored: one `trip_routes` (kind tour, vehicle
motorcycle, `tour_date`, `tour_start_minute`) plus a new exact span (`track_from_ms`,
`track_to_ms`, additive) and a `trip_route_tracks` row (source `travtrack`) cut from the
privacy-safe points. Stops inside become stations of the route via the existing
preview builder; no visits are written. Most control, two taps more.

**B. Quick action on a stop or leg.** Long-press a stop/leg: "Motorradtour von hier bis
hier"; first tap sets the start, second the end (or "bis nach Hause"). Same storage as A;
the pickers are replaced by the two taps. Fastest, but start/end precision depends on
the user's aim; needs a clear "Start gesetzt" state on the day view.

**C. Automatic suggestion.** A background finder looks for excursions: leave home zone,
return to home zone, long, winding, speed profile not car-like. Shows "Das sieht nach
einer Motorradtour aus" as an inbox suggestion; accept opens A's dialog pre-filled.
Opt-in only (new switch), never creates anything on its own. Highest value, highest
false-positive risk (a car trip looks the same without a vehicle signal).

Common to all: the tour owns its stops as `trip_stops` stations; they never become
visits (track-never-a-visit holds). Unanswered segments elsewhere stay inferred; the
tour sets the vehicle for its span by writing one `setMode`-style manual span so legs
inside read "motorcycle" and the car default is overridden without per-segment asks.

## 3. Recommendation

Build **A with B as its entry point**: one dialog, opened from a range or from a stop's
"von hier" action, always pre-filled by home-leave/home-return detection (reuse
`awayPeriods`' residence + a new same-day excursion finder, `AWAY_KM` smaller for this).
Reason: it reuses the roadtrip preview/write path almost entirely, needs one additive
column pair and one leg mode, and stays an explicit declaration. C comes later on top of
the same dialog once the finder has proven precise on the owner's own data.

## 4. Risks and owner questions

Risks: home zone as boundary fails when the ride starts elsewhere (then the
"longest standstill" fallback or manual pickers); privacy zones cut the first/last
kilometres near home (the line starts at the zone edge, say so); adding `motorcycle`
to `LEG_MODES` touches the Companion contract (additive, needs a min app version);
overlap with an already existing roadtrip/tour on the same span must be refused.

Multi-day tours with hotel nights fit the same design: the span is ms-based, stays
inside it become stations with `nights`, and the existing roadtrip kind
(`trackFromDay`/`trackToDay`) is the same thing at day granularity. Rule of thumb:
one day = kind tour, several days = kind roadtrip, same dialog and preview.

Owner questions:
1. Is a stop longer than 15 min (lunch, 2 h viewpoint) still just a station of the tour,
   or should a stay over a threshold (e.g. a hotel night) split it into a roadtrip?
2. Should "Motorrad" be a new leg mode everywhere (also in the day view and stats), or
   only a vehicle label on the tour?
3. Is C (suggestions) wanted at all, or is manual A/B enough?

## Decisions (owner, 2026-12-03)

- **Build A with B as the entry point.** C (automatic suggestion) is not built now.
- **The vehicle is a free choice, not motorcycle only.** The dialog offers every vehicle the tour model knows (car, motorcycle, bicycle, motorhome, and so on); motorcycle is merely preselected when the span looks like a ride from home or the source app says so. A bicycle ride or any other tour uses the same flow.
- Defaults taken from the recommendation, to be revisited on request: every stop inside the span stays a station of the tour; one hotel night turns the span into a road trip; the vehicle becomes a real leg mode (day view, statistics), not only a label.
