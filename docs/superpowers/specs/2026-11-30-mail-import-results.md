CONTRACT READY 2177900b3 (phase 2 status: "As built" at the end; rc.59 additions in "As built (rc.59 follow-ups)")

# Mail import results — the mail import without a "Prüfen" step

Owner, 2026-11-30: the mail import runs without a separate proposal step. The server reads a
mail, matches it against the account, and hands back a **result** per mail with the actions
that are possible. The Companion and the web show the same results; the phone does no parsing
and no matching. Minimum server version: **2.8.0-rc.58**.

The existing proposal endpoints (`/inbox`, `/messages/:id/*`, `/candidates/*`, `/excluded/*`)
keep working unchanged — this is additive.

## Phases

| Phase | Side | What | State |
|---|---|---|---|
| 1 | server | this contract | done |
| 2a | server | `mail_import_runs` + `mail_import_results`, the import job, the evaluator (all states), the actions, undo, auto-attach, OpenAPI, the account setting | branch `feat/mail-import-results` |
| 2b | web | a minimal results list in the inbox's mail section ("Alle auswerten", one row per result, its actions) | branch `feat/mail-import-results` |
| 3 | companion | results screen against these routes | travstats-companion |
| 2c | server + web | rc.59 follow-ups: own-mailbox authserv-id + suggestion, `unevaluatedCount`, `create`/`applyUpdate`/`applyCancellation` for rail, rental, cruise, ferry, place | branch `feat/mail-results-followups` |
| later | server | `create` for bus and package | open |

## Contract

All routes below are under `/api/v1/mail-intake`, cookie or token auth, bare JSON (the router's
family per ADR 0001). Writes need the write scope; the demo account is refused like the other
mail-intake writes. Every error body is `{ error: <message>, code: <CODE>, ...extra }` as
elsewhere in this router.

### Start an import job

`POST /import-jobs`

```json
{ "mailIds": ["<MailIntakeMessage id>"], "candidateIds": ["<scan candidate id>"], "all": false }
```

- `mailIds` — mails the intake already holds (an inbox card, an excluded mail with a kept
  original). Optional, max 500.
- `candidateIds` — mails from the scan's "probably missing" list (downloaded now). Optional,
  max 500.
- `all` — "Alle auswerten": every open/failed scan candidate plus every open inbox mail of the
  account (status proposed, nothing, failed; not dismissed). When true, the two lists are
  ignored.
- At least one id, or `all: true`.

`202` → `{ "jobId": string, "total": number }` — `total` counts mails.

Errors: `400 VALIDATION_FAILED`; `404 MAIL_SOURCE_NOT_FOUND` (candidates given and no mailbox);
`409 MAIL_INTAKE_OFF`; `404 MAIL_RESULT_NOTHING_TO_DO` (no id resolved to a mail of this
account); `409 MAIL_IMPORT_RUNNING` with `{ jobId }` (one import run per account at a time —
the answer names the running one).

Progress is read through the results route below (it carries the run), or through the
existing `GET /api/v1/jobs/:id` (kind `mailIntake.results`, `progress: {done, total}`). The
run is stored, so its progress survives the job registry's one-hour memory and a restart; a
run interrupted by a restart reads `status: "failed"`, `error: "interrupted"`.

### Read results

`GET /import-jobs/:jobId/results?cursor=<string>&limit=<1..50, default 20>`

```json
{
  "run": { "jobId": "…", "status": "running|succeeded|failed", "done": 3, "total": 10,
           "startedAt": "ISO", "finishedAt": "ISO|null", "error": "string|null" },
  "items": [Result],
  "nextCursor": "string|null"
}
```

Results appear as each mail finishes, ordered by when they finished (oldest first), so polling
with the last `nextCursor` only returns new ones. `404 MAIL_IMPORT_RUN_NOT_FOUND` for a run of
another account or an unknown id.

`GET /results?state=<state>&cursor=&limit=` — every **open** result of the account (newest
first): not resolved and not dismissed. Auto-attached results are resolved and not listed here;
they are in their run's results. `{ items: [Result], nextCursor, unevaluatedCount }` —
`unevaluatedCount` (rc.59, integer) counts the mails `all: true` would read that have no result
yet, open or resolved: open inbox mails (proposed, nothing, failed; not dismissed) and open or
failed scan candidates, each without a stored result. "Alle auswerten (N)" shows it.

`GET /results/:resultId` → `{ result: Result }`; `404 MAIL_RESULT_NOT_FOUND`.

### Result

| Field | Type | Notes |
|---|---|---|
| `resultId` | string | stable per mail: a later run over the same mail updates the same result |
| `runId` | string \| null | the last run that evaluated it |
| `mailId` | string \| null | the `MailIntakeMessage` id; null only when a candidate could not be downloaded |
| `candidateId` | string \| null | the scan candidate it came from, if any |
| `receivedAt`, `from`, `subject` | string \| null | the mail's headers |
| `state` | enum | `recorded`, `documentMissing`, `new`, `ambiguous`, `update`, `cancellation`, `nothingFound`, `error` |
| `kind` | string \| null | the parsed domain (`flight`, `lodging`, `cruise`, `rail`, `rental`, `bus`, `ferry`, `package`, `place`) |
| `provider` | string \| null | airline, hotel, cruise line, operator — as read |
| `startDate`, `endDate` | `YYYY-MM-DD` \| null | the booking's local calendar days (end null for a one-day booking) |
| `label` | string \| null | route or place: `MUC → VIE`, the hotel's name, the ship, … |
| `bookingReference` | string \| null | as read |
| `payload` | object \| null | the parser's normalized body for this mail (`ParsedDocumentBody`, the shape `/email-parse` answers) |
| `existingEntry` | `{type, id, parentId?, label}` \| null | the entry this mail belongs to (exact reference match, or the one the user picked) |
| `candidates` | `[{type, id, parentId?, label, reason}]` | possible entries when not exact; `reason`: `same_day`, `same_flight_number`, `same_lodging`, `same_route` |
| `suggestedTrips` | `[{id, name, reason}]` | `reason`: `dates_inside`, `dates_overlap`, `dates_adjacent` (≤ 2 days apart) |
| `documentId` | string \| null | the kept original (`.eml` Document) |
| `allowedActions` | string[] | subset of `attach`, `create`, `assign`, `applyUpdate`, `applyCancellation`, `dismiss`, `retry` — the client offers exactly these |
| `error` | `{code, retryable}` \| null | `code`: the intake's reason codes (`parse_failed`, `parser_timeout`, `llm_not_allowed`, `mail_gone`, `mail_too_large`, `unreadable_mail`, `document_not_kept`, …) |
| `change` | object \| null | for `update`/`cancellation`: `{ intent: "change"\|"cancellation", target: {type,id,parentId?,label}, fields: [{field, before, after}], summary }` — `summary` is one language-neutral line of values (`2024-05-01 → 2024-05-02`, `scheduled → cancelled`); the client words the intent |
| `resolution` | object \| null | `{ action, at, auto, entry: {type,id,parentId?} \| null, undoToken: string \| null, dismissReason: string \| null }` |
| `createdAt`, `updatedAt` | ISO | |

`type` values for entries: `flight`, `lodgingStay`, `cruise`, `railJourney`, `rentalBooking`,
`busJourney`, `ferryJourney` (the Document link vocabulary).

#### States and their actions

| State | Means | `allowedActions` |
|---|---|---|
| `recorded` | the entry exists and the original is filed with it (already, or auto-attached now) | — (undo through `resolution.undoToken` when auto) |
| `documentMissing` | the entry exists, the original is not filed with it | `attach`, `dismiss` |
| `new` | something was read, no entry matches | `create`¹, `assign`, `dismiss` |
| `ambiguous` | no exact match, but `candidates` | `assign`, `create`¹, `dismiss` |
| `update` | a change mail for `change.target` | `applyUpdate`², `attach`, `dismiss` |
| `cancellation` | a cancellation mail for `change.target` | `applyCancellation`², `attach`, `dismiss` |
| `nothingFound` | the mail was read, no booking in it | `retry`, `dismiss` |
| `error` | download or parse failed | `retry` (when `error.retryable`), `dismiss` |

¹ `create` is offered for the kinds the server can create from the payload: **flight and
lodging in rc.58; rail, rental, cruise, ferry and place (activity) since rc.59**. For the other kinds the web keeps its import dialog; the phone shows the
result with `assign`/`dismiss` and a hint to finish it on the web. More kinds arrive without a
contract change (they simply appear in `allowedActions`).
² `applyUpdate` / `applyCancellation` are offered when `change.fields` is non-empty and the
target is a flight or a stay (rc.58), or since rc.59 a `railJourney`, `rentalBooking`, `cruise`
or `ferryJourney`; otherwise only `attach`/`dismiss`. `applyUpdate` writes `flightNumber`,
`departureLocal`, `arrivalLocal` (flight), `checkIn`, `checkOut` (stay), `departureLocal`,
`arrivalLocal` (rail, ferry), `pickupLocal`, `returnLocal` (rental) and `startDate`, `endDate`
(cruise, `YYYY-MM-DD`).

A resolved result has `allowedActions: []` except as noted under undo.

### Actions

All `POST /results/:resultId/<action>`; each answers
`200 { result: Result, entry: {type,id,parentId?} | null, undoToken: string | null }`.

| Route | Body | Effect |
|---|---|---|
| `attach` | `{}` | files the original with `existingEntry` (or `change.target`). Adds the document only; never changes the entry |
| `create` | `{ tripId?: string } \| { newTrip: { name: string } }` (both optional; at most one) | creates the entry from `payload`, files the original with it, puts it on the trip |
| `assign` | `{ entryId: string, entryType?: string }` | files the original with that entry (one of `candidates`, or any own entry of the result's kind; `entryType` defaults to the kind's type) |
| `apply-update` | `{}` | writes `change.fields` onto the target, files the original |
| `apply-cancellation` | `{}` | sets the target's status to cancelled, files the original |
| `dismiss` | `{ reason?: "marketing"\|"already"\|"not_mine" }` | hides the result (and its inbox card); a reason teaches the same rule as the inbox's dismiss (the existing `DISMISS_REASONS`) |
| `retry` | `{}` | starts a run over this one mail → `202 { jobId, total: 1 }` (no undo) |

Undo: `POST /results/undo` with `{ undoToken }` → `200 { result: Result }` — the result returns
to its unresolved state with the actions it had. Only the latest action of a result can be
undone; the token is single-use.

**Idempotency.** Repeating the action a result is already resolved with returns the same answer
(same `entry`, same `undoToken`) and writes nothing. A different action on a resolved result:
`409 MAIL_RESULT_RESOLVED` with `{ result }`.

**The re-check on save.** `create` matches again right before it writes: when an entry with the
booking reference (or the same flight on the same day / the same stay) now exists, nothing is
created and the answer is `409 ALREADY_RECORDED` with `{ entry: {type,id,parentId?} }`; the
result moves to `documentMissing`/`recorded` accordingly. A double tap therefore never makes
two entries.

Action errors: `404 MAIL_RESULT_NOT_FOUND`; `409 MAIL_RESULT_ACTION_NOT_ALLOWED` (not in
`allowedActions`); `409 MAIL_RESULT_RESOLVED`; `409 ALREADY_RECORDED`; `404 TRIP_NOT_FOUND`;
`404 MAIL_RESULT_ENTRY_NOT_FOUND` (assign to an entry not the account's);
`409 MAIL_DOCUMENT_GONE` (the kept original was deleted); `409 MAIL_RESULT_STALE`
(apply-update / apply-cancellation: the entry changed since the evaluation; nothing is written
and the result carries the fresh `change`); `404 MAIL_UNDO_NOT_FOUND` (unknown,
used or superseded token); `409 MAIL_UNDO_STALE` (undo of `create` after the entry was edited —
nothing is deleted then).

### Auto-attach

An earlier security review made mail attach **suggestion-only** (`classify/decide.ts`,
`exclusions.acceptAttach`): a sender can be forged and a linked document reaches shared trips.
This feature reopens it for exact matches only, and keeps every guard that justified the rule:

1. **Own source.** The mail came from the account's own configured mailbox (a personal
   `imap_folder` source of this user). A mail forwarded to the instance mailbox is never
   auto-attached.
2. **Exact match.** The booking reference/PNR the parser read equals the entry's (normalized
   as `bookingLookup.normalizeReference`) **and** the booking's start day equals the entry's
   local start day (flight departure day, stay check-in day, …). A reference alone, a date
   alone, or several entries matching → no auto-attach.
3. **Undo.** The result reads `recorded` with `resolution.auto: true` and an `undoToken`;
   undo unlinks the document again and the result becomes `documentMissing`.
4. **Adds only.** Auto-attach files the document; it never writes a field of the entry. A
   change or cancellation is never applied automatically.
5. **Switchable.** Account setting `mailAutoAttachExact` (default `true`), read and written
   through the existing settings route (`GET/PUT /api/v1/settings`, field
   `mailAutoAttachExact: boolean`). Off → the same mail reads `documentMissing`.
6. **Authenticated provider** (security review 2026-11-30). The TOPMOST
   Authentication-Results header of the kept mail, written by the source's configured
   authserv-id (fail closed: none configured → never authenticated; a header further down is
   never read), shows DMARC pass for the From domain, or
   DKIM pass with a signing domain aligned to it, AND the From domain is a known booking
   provider in the sender catalogue (`bookingSenders.json` plus the source's own list).
7. **No blocked or excluded sender.** No deny rule of the account matches the mail, and the
   classifier did not exclude it.
8. **Not shared.** The entry is not a shared copy (`shareKey`) and not on a linked trip
   (`shareGroupId`): a link there would propagate into another account.

Any failing guard leaves the result `documentMissing` with `attach` as the user's action.
The guards live in `services/mailIntake/results/autoAttachGuards.ts`, one test each.

## Interim notes

- Kinds that `create` supports in rc.58: flight, lodging.
- Results live in `mail_import_results` (one per mail), runs in `mail_import_runs`.

## As built (phase 2a/2b)

- Server: `services/mailIntake/results/*`, routes `routes/mailIntake/results.ts`, OpenAPI
  `services/openapi/paths/mailImportResults.ts`, tests `routes/__tests__/mailImportResults.test.ts`.
- Changed against the first contract commit: the dismiss reasons are the existing
  `marketing | already | not_mine`; a validation error is `VALIDATION_FAILED` (the router's
  code); `applyCancellation` is limited to flight and stay like `applyUpdate`.
- A flight `create` whose airport the catalogue does not know answers
  `409 MAIL_RESULT_ACTION_NOT_ALLOWED` (field `airport`).
- An unmatched change or cancellation mail reads `ambiguous` (same-day candidates) or `new`.
- Undo of a `create` with `newTrip` removes the entry, not the trip that was made for it.
- Further 409 codes: `MAIL_RESULT_STALE` (apply-update/-cancellation when the entry changed since
  the evaluation; the result then carries the fresh `change`). `create` of a lodging mail with
  several stays answers `MAIL_RESULT_ACTION_NOT_ALLOWED` (finish it in the import dialog).
- Undo of `create` refuses (`MAIL_UNDO_STALE`) after ANY later edit of a created entry; undo of
  `applyUpdate`/`applyCancellation` refuses when the written values no longer stand.
- A flight booking's segments are created all or none.
- A source without an authserv-id never auto-attaches; set it under the mailbox settings. No
  automatic detection on the first fetch (a sender could place the first header).
- (rc.59) The own mailbox takes `authservId` too: `PUT /source` with `authservId`
  (`string | null`, optional; absent keeps the stored one, null clears it, a move to another
  host/user/folder drops it). `GET /source/authserv-suggestion` →
  `{ suggestion: { authservId, mailCount } | null }`: the authserv-id of the topmost
  Authentication-Results header of the newest kept mails, offered only when ≥ 10 mails carry the
  same id and none carries another. Never stored by the server; the web offers
  "Vorschlag: <id> übernehmen" and saves on the click.
- The "mail from the instance mailbox" guard is `source.kind === "imap_folder"` with the
  account as owner; forwarded mail (`instance_mailbox`) is never auto-attached.

## As built (rc.59 follow-ups)

- Contract additions (all additive): `authservId` on the personal source body,
  `GET /source/authserv-suggestion`, `unevaluatedCount` on `GET /results`, `create` for rail,
  rental, cruise, ferry and place, `applyUpdate`/`applyCancellation` for rail, rental, cruise,
  ferry; `MAIL_RESULT_STALE` now published in the OpenAPI.
- Before rc.59 auto-attach could never fire for an account: the personal source refused
  `authservId` as an unknown key.
- `create` per kind goes through the create path the import dialog uses (`createKinds.ts`):
  rail `createRailRideOnce` (legs chained, all or none), rental `applyConfirmation`, cruise and
  ferry their create handlers, place `previewPlaceImport` + `commitPlaceImport` (entry
  `placeVisit` with `parentId` = place). Undo deletes through the DELETE handlers (place: the
  import batch is reverted) and refuses with `MAIL_UNDO_STALE` after a later edit.
- `create` answers `409 MAIL_RESULT_ACTION_NOT_ALLOWED` with a `field` for what the dialog must
  finish: `station` (a rail station without a position; a ferry port that is neither one of the
  account's own crossings nor a single catalogue port of that name — nothing is geocoded),
  `reservation`, `transit` (a non-train leg), `kind` (rental document that is not a
  confirmation), `input` (the create schema refused the reading), `visitedAt`/`position` (place),
  `place` (the place exists without a visit that day), `booking`/`rental`/`cruise`/`ticket`
  (none or several in one mail). The fly & cruise flights of a cruise mail are not created.
- The re-check for place is the place preview's match plus a visit within a day of the ticket's
  day (`ALREADY_RECORDED` with the `placeVisit`).
- The cruise result facts read the resolved `input` (the parse route's shape); before, a cruise
  result showed no provider, dates or reference.
- A change mail with several legs/crossings compares the one leaving from the entry's station;
  none or several → no fields. A restore of a derived status (completed, in progress) writes
  `scheduled`.
- Not built: `create` for bus and package.
