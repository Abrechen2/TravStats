# Documents in linked trips (2026-11-29)

Owner decision 2026-11-29, second half: documents travel in linked trips. First half (place visits,
entry notes, the per-person switches) is on `feat/share-visits-docs-notes`.

## Design

- **Shareable row.** A document's _link_ to a shared entry, or to the shared trip itself, is the
  share type `document` (last in `SHARE_ENTITIES`, delegate `documentLink`). `document_links` gains
  `share_key` and `user_id` (filled by a trigger from the document; unique `(user_id, share_key)`).
  A receipt filed with an expense stays private (expenses are not shared).
- **Facts** (`facts/document.ts`): name, format, MIME type, size, sha256, kind, date, plus the
  pseudo-fact `entryRef` (the entry by share key; null = the trip). Private: the note, the parse,
  the companion, a rental category. A receiver can change name, kind and date; bytes never change.
- **Propagation.** The link writers in `services/documents/` snapshot a document's links before
  writing and hand them to `propagateDocumentLinks` after: a new link on a shared trip is keyed and
  offered, a moved one updates the copies' target, a removed link or a deleted document is reported
  only (copies stay).
- **Confirm-first, always.** An incoming document is held as a pending create in the trip's item,
  on every path (live create, trip share/accept, `entries`, resync), whatever the account's mode.
  The inbox shows "Dokument: Rechnung.pdf (PDF, 230 KB)" (`document` on the change view).
- **Bytes on apply.** `decidePending` first runs `documents/transfer.prepareDocuments` outside the
  transaction:
  - same bytes held by the receiver → reused (no copy, no quota); a sender on this server → the
    bytes are read from the sender's own document with that hash (the local case, no network hop)
    and checked like fetched ones; another account's file is never named on a hash alone;
  - otherwise a signed `share-doc-get` (feature `share-documents`) to the server the document came
    from, as the receiver's own pairing there (its admitted origin, never an address from a
    message). The receiver checks consent and its `documents` switch at that moment; the server
    answers only for a member that takes messages with a consent that holds and its own person's
    switch on, and only with a document that person filed themselves under that key on a trip of
    that group (not another member's, not a received copy, not an expense receipt) whose hash is
    the one asked for (`documents/serve.ts`).
  - Bounds: per file the upload's format limits (10 MB max), per confirmation 50 MB, per account
    and day 200 MB, plus the storage quota (`SHARE_DOCUMENT_QUOTA_MB`, default 2048, 0 = off).
  - The bytes land in quarantine (`uploads/.share-incoming/<user>/<sha256>`, outside the store and
    the backup, path built from validated id and hex hash only), after size, sha256 and the
    upload's format checks (PDF/images/GPX…, no DTD/entity in XML).
  - The transaction then makes the receiver's own document (`documents/receive.ts`); over quota it
    refuses the whole confirmation (`SHARE_DOCUMENT_QUOTA`) and nothing is written. Quarantine is
    emptied either way; a file written into the store by a rolled-back transaction is released.
  - Reject fetches nothing.
- **Switch.** `documents` (`share_type_prefs`) off on either side of a local pair, or on this side of
  a pairing, withholds documents in propagation, resync (counted withheld), the offer preview,
  delivery and the byte read. The web shows "Dokumente teilen" next to "Orte teilen".
- **Hub forward (fix).** On a home server, an entry-create withheld from one local recipient by
  their switch still spreads on to the other members here and the third servers that may receive
  it (`inbound.applyEntryCreate`, `propagate.spreadCreate`).

## Contract delta

- Additive: feature `share-documents`; wire entity `document` (shape `DOCUMENT_SHAPE`), gated per
  peer like `placeVisit`; offer counts `documents?`; peer message `share-doc-get` → `share-doc-reply`
  (`ok` with `sha256`, `dataBase64`, or `notMember`/`unavailable`/`withheld`).
- API: pending change view gains optional `document {name, format, sizeBytes}`; apply may answer
  `SHARE_DOCUMENT_{TOO_LARGE,TYPE_REFUSED,HASH_MISMATCH,UNAVAILABLE,BUDGET,QUOTA}`.
- `documents.source` may be `shared`; `document_links.provenance` may be `shared`.

## Open

- A relayed document (author on server A, received through the home B) is asked for at B, and B
  serves only documents its own person filed themselves — never another member's copy, never a
  received copy (security review 2026-11-29). So a relayed document answers
  `SHARE_DOCUMENT_UNAVAILABLE` until a relay rule is decided.
- The daily budget counts the shared documents kept in the last 24 h; one deleted meanwhile no
  longer counts (no transfer ledger).
- No prefetch into quarantine: the bytes are fetched on apply only.
