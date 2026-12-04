# Business place visits in linked trips ask their author first

Owner decision 2026-12-04: a place visit whose purpose is `business` (customer names in its place
and notes) is never shared into a linked trip silently. Choice made: ask per entry.

## Behaviour (server, `services/sharing/business/`)

- The gate is on the author's side, before a share key exists. A held visit has no key, so no
  copy, notice, pending item or federation message names it on the other side. Documents filed
  on it wait with it (`adapters/document.ts` excludes a link to an unkeyed business visit).
- Per share group (the author's own trip of it) `trips.share_business_visits`:
  `share` (immer teilen) | `never` (nie teilen) | `ask` (fragen, default; NULL reads as `ask`, so
  every existing group asks).
- `ask`: the visit gets a `share_business_holds` row (`pending`). "Teilen" shares exactly that
  visit and its documents; "Privat lassen" turns the row `private`, never asked again.
- A shared visit that turns business under `ask` holds the update (row `kind = update`, `before`
  = the facts the group last got). Visits shared as business before this gate keep syncing;
  under `never` a shared business visit stops syncing. Nothing is retracted on the other side.
- Bulk keying (first share, link, resync) leaves business visits out unless `share`, and holds
  them under `ask`. Ticking another account's business visit in a link does not release it.
- Switching to `share` releases what is waiting; to `never` drops the waiting questions.
- A visit with a hold, and a document or timeline stop filed on a held or unshared business
  visit, loads as `withheld`: it is not created, kept in step, paired, resent, or sent in the
  federation snapshot, and it is released together with the visit.
- A link that pairs a business visit not cleared for the group with the other account's visit
  settles no text either way; the visit is held as an update against the other side's facts,
  so "Teilen" sends exactly the difference.
- Checked and not carrying visit text: `remembered_note` / provenance (never a share fact), visit
  photos (not shared), the trip journal (private), share notices (keyed rows only; the business
  card names counts), the leaderboard (totals only; a business visit is an anonymous count),
  trip offers to another server (counts of keyed entries), the federation resend
  (`resyncKeys.ts`, withheld rows left out).
- The cross-server stats view (`federation/remoteStats.ts`) sends no business visit and no
  document filed on one, not even as a count: a stats viewer is in no share group.
- On release, a shared stop or document of the visit sends what changed on it while it waited.
- Not covered: the device-encrypted record transfer (`federation/e2e`) publishes the place
  catalogue and visits of a trip or domain the user selects; that is an explicit per-transfer
  choice and needs the owner's decision.

## Contract (additive, enveloped; minimum server: the release carrying this branch)

| Endpoint | Body / answer |
|---|---|
| `GET /sharing/business-holds` | `{trips: [{tripId, tripName, mode, count, updatedAt, entries: [{id, placeVisitId, kind: create\|update, placeName, times: {visitedAt}}]}]}` — one entry per trip; the notice text uses `count` only |
| `POST /sharing/business-holds/release` | `{holdIds: uuid[1..500]}` → `{released}` |
| `POST /sharing/business-holds/keep-private` | `{holdIds}` → `{kept}` |
| `GET /sharing/trips/{tripId}/business-mode` | → `{mode: share\|never\|ask, explicit}` |
| `PUT /sharing/trips/{tripId}/business-mode` | `{mode}` → `{mode, explicit: true, released}`; 404 `TRIP_NOT_FOUND` |
| `GET /sharing/inbox/count` | new field `businessHolds` (trips waiting), included in `count` |

Another account's hold ids answer like ids that do not exist (`released: 0`). The member never
sees a hold. Copy: no "Freigabe" (sharing terminology rule, `sharingTerminology.test.ts`), so the
button is "Teilen" / "Share".
