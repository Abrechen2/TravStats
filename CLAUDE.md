# TravStats

Self-hosted travel logbook (flights, cruises, more) — Express/TypeScript backend + React/Vite/TypeScript frontend.

## Dev Commands

```bash
# Install everything
npm run install:all

# Run backend + frontend together
npm run dev           # alternative: scripts/dev-all.sh

# Run them separately
npm run dev:backend   # port 8000
npm run dev:frontend  # port 3000
```

## Deploy & Release Workflow

**No PRs.** Solo project — no pull-request ceremony. Branching strategy
is scoped to change size:

| Change size | Branch | When |
|---|---|---|
| Trivial (≤3 files, docs/tooling, no app logic, no DB) | Direct commit to `main` — only with the owner's explicit OK | Typo, lint fix, doc tweak |
| Risky fix (multi-file, logic, migration, dep bump) | `fix/<slug>` off `main` | Any bug fix with blast radius |
| Small feature | `feat/<slug>` off `main` | Isolated enhancement |
| Large / long-running feature | `dev/<slug>` off `main`, NEVER commit to main until complete | Multi-phase work (e.g. `dev/multi-domain-v1` for cruise) |

**Rule of thumb:** develop on a branch. `main` mirrors what is (about to be)
released, so landing anything there is a product decision, not a workflow step.

**`main` is the deploy trunk** — every commit on `main` is a candidate
for `/deploy`. Dev branches never deploy.

> **Merging into `main` is the owner's RELEASE decision.** A branch being
> green, reviewed and complete says nothing about whether it should ship.
> When a branch is done: report it, then ask as a **single, isolated
> question** whether to merge — never bundled into a list of next steps
> where a general "ja" could be mistaken for release consent.

### Who writes to `main` (since 2026-09-25)

Two writers: the owner and the Claude sessions. Three rules hold regardless:

1. **Before moving `main`, fetch both remotes** (`git fetch origin main &&
   git fetch forgejo main`). If either moved, merge it into the branch being
   integrated and re-run the gates first.
2. **Fast-forward only, pushed to both remotes.** Never force-push `main`.
   When the two disagree, reconcile from Forgejo.
3. **No pull requests, on Forgejo or GitHub** (owner, 2026-12-05): branch →
   the owner's explicit OK → fast-forward merge pushed to both remotes, nothing
   else. The Forgejo runner (`.forgejo/workflows/`, on the homelab — change it
   deliberately) must be green on the branch head before the merge. A Forgejo
   issue is `forgejo#N` in every commit message, never a bare number.

The three-writer era with Paperclip (2026-09-25 to -27) and its other rules:
`docs/claude-md-history.md`.

### Long-running feature branches (`dev/<slug>`)

1. **Merge `main` into the dev branch after every main release** (`git merge main`), early and often, so conflicts stay small.
2. **Do NOT touch `backend/VERSION` or `CHANGELOG.md` on a dev branch** — both are owned by `/deploy` on main; `main → dev` merges carry them.
3. **Never `rebase main`** onto a long-running dev branch: it rewrites history and breaks pre-commit hook caches and commit refs baked into memory and plan docs.
4. **Final merge:** last `git merge main` on the branch, full tsc + tests + manual smoke, then `git merge --no-ff dev/<slug>` on `main` (explicit merge commit) and `/deploy`.

### Short-lived fix/feat branch workflow

Branch `fix/<slug>` or `feat/<slug>` off `main`, commit there, merge back (fast-forward is fine), delete the branch, `/deploy`.

### RC-first rule (every release, no exceptions)

> **Full pipeline + staging:** see **`docs/RELEASE_WORKFLOW.md`**. Since
> 2026-07-04 the RC lands on the **RC Server** (a prod-data mirror)
> FIRST — cloned via `scripts/stage-rc-from-prod.sh` — and only then on prod.
> "RC Server" is the renamed role of the former beta server (host unchanged).

Every release — major, minor, patch, security fix, beta bump — starts
as a **Release Candidate**:

1. `/deploy` builds `:X.Y.Z-rc.N` (or `:X.Y.Z-security-rc.N`, etc.),
   pushes to GHCR, deploys that RC tag to Underworld.
2. Same RC also gets a **git tag** (`v<RC_TAG>`) and a **GitHub
   Pre-release** (`--prerelease`, never `--latest`) — so every RC is
   visible in all three places (GHCR tag, git tag, GH Releases list).
3. The RC runs on prod and gets verified (health check + user UAT).
4. **Only on the user's explicit promotion command** (e.g. "promote",
   "mach den echten Release", "final") are the final tags
   `:X.Y.Z` / `:latest` / `:stable` cut via `docker buildx imagetools
   create` — byte-identical retag, no rebuild.
5. Docker Hub mirror and `/release` (final GitHub Release with
   `--latest`) only after promotion.

No final tag ever comes from a fresh build. No release happens without
an explicit manual command from the user.

### `/deploy` — builds an RC
Use the `deploy` skill. Runs fully automatically up to the RC deploy:
1. Analyses commits since the last version bump.
2. Auto-determines the bump type (`feat:` → minor, `fix:/chore:/…` →
   patch).
3. Drafts the changelog entry as prose.
4. Shows version + changelog draft → **one confirmation**.
5. Writes `backend/VERSION` + `CHANGELOG.md` and commits.
6. Builds the RC Docker image, pushes to GHCR, deploys the RC tag to
   prod, health check and cleanup. Stops and waits for promotion.
7. **Announce the RC in Discord** — after the RC is live, post to
   `#beta-channel`:
   ```bash
   cd tools/discord-setup && npm run announce rc <RC_TAG>   # e.g. 2.3.0-rc.1
   ```
   Reads the matching `CHANGELOG.md` entry automatically (the `-rc.N`
   suffix is stripped for the lookup). Needs `tools/discord-setup/.env`
   (bot token + guild id) — see `tools/discord-setup/README.md`.

### `/release` — GitHub release (after promotion only)
Use the `release` skill. Requires the final tags (`:X.Y.Z` / `:latest`
/ `:stable`) to already exist on GHCR from a prior promotion — the
skill refuses to run otherwise. Aggregates every changelog entry since
the last GitHub release, creates a git tag, publishes a GitHub release
with `--latest`. No new deploy — the code is already running.
After the GitHub release is published, **announce it in Discord** — post
to `#announcements`:
```bash
cd tools/discord-setup && npm run announce release <X.Y.Z>   # e.g. 2.3.0
```

## Build Checks (MANDATORY before `/deploy`)

```bash
# Backend
cd backend && npx tsc --noEmit && npm run lint && npm test -- --forceExit

# Frontend
cd frontend && npx tsc --noEmit && npm run lint && npx vitest --run

# Repo-level checks (file-size ratchet + Prisma schema drift).
# check:drift needs a reachable Postgres and does not read backend/.env.
DATABASE_URL="postgresql://…" npm run check

# Coverage ratchet — after a run with coverage and the json-summary reporter
# (`npx vitest --run --coverage --coverage.reporter=json-summary`,
#  `npx jest --forceExit --coverage --coverageReporters=json-summary`).
npm run check:coverage -- frontend
npm run check:coverage -- backend
```

CI (`.github/workflows/ci.yml`) runs all of this as required jobs; how it got
there is in `docs/claude-md-history.md`.

A green badge therefore covers the backend suite too. See **Rules** below for
what is machine-enforced and what is not.

## Docker & Deployment

Deployment details (server IP, SSH commands, compose paths, port mappings) live in
**`CLAUDE.local.md`** (gitignored, created locally).

## Where a finding goes — issue or board item

**New issues are created on Forgejo only, never on GitHub** (owner, 2026-12-05; global rule
`~/.claude/rules/common/git-workflow.md`). This repository is public, and a GitHub issue is a
published statement. Issues that external users open on GitHub are answered or closed only when
the owner asks.

| Finding | Where |
| --- | --- |
| Anything a user can hit, see, or must act on — a wrong number on screen, data at risk, a broken import — however it was found | **Forgejo issue** on `dennis/TravStats`; it may quote internal paths, host names, sample data and measurement runs |
| Internal engineering and tooling — our own scripts, test-suite noise, log hygiene with no user-visible effect, chores like wiring a check into CI | **Leitstand item**, no issue anywhere |
| Exploitable **and** still open | **GitHub private security advisory** (draft), never a public issue; publish it once the fix ships |
| Infrastructure, hosts, scope decisions, pentest notes | stays out of every tracker — `CLAUDE.local.md`, `ROADMAP.local.md`, `TravStats-local` on Forgejo |

An internal finding becomes an item in `roadmap.local.yaml` with
`source: { type: audit }` (found by a sweep) or `{ type: owner }` (a decision or
a wish). Those carry a **title**, because they have no live anchor to read one
from — the schema enforces it, and it enforces the mirror rule too: a `github`
or `forgejo` item must NOT carry a title, since its title is read live.

### Three trackers, one reference convention

The numbering spaces are independent and have already collided (GitHub `#36` is a zod bump,
Forgejo `#36` the boarding-pass OCR bug):

| Written       | Means                                   |
| ------------- | --------------------------------------- |
| `#36`         | GitHub, `Abrechen2/TravStats`           |
| `forgejo#36`  | Forgejo, `dennis/TravStats`             |
| `companion#3` | Forgejo, `dennis/TravStatsCompanion`    |

1. **Never write a bare number for anything but GitHub** — GitHub renders it as a link to the wrong thing, and `git log` has no surrounding context.
2. **A reference means the same thing in every repository it is read in** — `forgejo#42` is `dennis/TravStats` issue 42 also inside the Companion repo, `companion#3` also inside the Companion itself.
3. **`companion#N` stays reserved for the Companion's Forgejo tracker**; its unused GitHub tracker must never inherit the bare `#N`.

Write cross-repository references in full where prose allows ("`dennis/TravStats` forgejo#42").
The Leitstand reads Forgejo items live through `tea` (`source: { type: forgejo, ref: 36 }`, no
title; `forgejo:` block in `roadmap.local.yaml`), as it reads GitHub through `gh`.


## Commit Requirement

**Every change must be committed before the session ends.**

## The server is the record — the Companion is only a companion

Owner, 2026-10-20, verbatim: „denke daran das der Server immer alles wissen muss
die App ist nur ein Companion".

Everything a client collects or derives — the Companion first of all — reaches
this server. A client holds a cache, never the only copy; the server is what
the web shows, what backups carry and what survives a lost phone. A feature
whose data lives on a device only contradicts this rule and needs the owner's
explicit answer. The server side of a Companion feature is part of the feature,
not a follow-up. First case: trip recording, reversed from device-only
(companion#73, forgejo#316, `routes/trips/tripRecording.ts`).

## Language Policy

English for code, comments, commits and docs; frontend copy is German first with an English
mirror (`~/.claude/rules/common/language.md`). DE and EN move together — enforced by
`frontend/src/i18n/__tests__/localeKeyParity.test.ts`, because a missing key is silent:
react-i18next renders the key itself.

## Critical Gotchas

These are design invariants — facts about how this code is wired, not rules.
The rules, and which of them a machine actually holds, are in **Rules —
enforced, and merely practised** below. Each bullet is the rule and its guard; the
full original text (what broke, what was measured) is in `docs/claude-md-history.md`
under "2026-12-05 cleanup" — read it before changing the code a bullet protects.

- **NEVER run `taskkill`** — do not kill processes. If a port is busy, ask the user to handle it.
- **Pino logger** — `utils/logger.ts` exports the logger as a **default** export (`import logger from '../utils/logger'`); the named exports are the category loggers (`httpLogger`, `parserLogger`).
- **Prisma 7 imports and JSON fields** — import `Prisma` and `PrismaClient` from the re-export `backend/src/prisma.ts`, never from `@prisma/client` (its types point at a path the `prisma-client` generator never writes, so every `Prisma.*` type quietly becomes an error). Cast JSON via `as unknown as Prisma.InputJsonValue`; the JSON null sentinel is `typeof Prisma.JsonNull`. Construct a client only through `createPrismaClient()` (`backend/src/prismaClient.ts`; the Rust-free client needs the `@prisma/adapter-pg` adapter). The generated client (`backend/src/generated/prisma`) is gitignored; client middleware is gone — `db.ts` logs through `$extends`, tests watch queries with `observeQueries()`.
- **deck.gl + MapLibre** — use the `MapboxOverlay` + `useControl` pattern (NOT the `<DeckGL>` React component — it causes a WebGL conflict with MapLibre 5.x).
- **GeoJSON coordinates** — come from `geometry.coordinates` (LineString), NOT from `departureAirport.lat/lon` (unpopulated).
- **Auth cookie** — the JWT is an HttpOnly cookie (not a bearer token). Set `withCredentials: true` on every Axios instance.
- **Prisma migrations** — schema changes always via `npx prisma migrate dev` (never manually), and `npm run check:drift` must stay green — ask it, not a doc. **One exception kind: a rename Prisma cannot see** (`migrate dev` reads a renamed model as drop + create, and every row is gone). Such a hand-written migration ships with a test that replays the file against rows in the OLD shape and asserts they survive (template: `backend/src/__tests__/migration.loyaltyMemberships.test.ts`; second case `migration.timeModelBackfillMarker.test.ts`, which also replays `rollback.sql` and `undo-backfill.sql`).
- **`partialIndexes` preview feature (since 2.7)** — enabled in `schema.prisma` for the lodging-chain catalogue's partial unique index (`@@unique([name], where: raw("user_id IS NULL"))`) and to declare the hand-written partial index on `flights`; without that declaration the next migration would drop it. A partial index reported by `check:drift` is a real signal, not noise to be migrated away.
- **React hooks** — `useTranslation` is imported from `'../hooks/useTranslation'` (a project wrapper), not directly from `react-i18next`.
- **Beta gating (since 2.4.0)** — unfinished features register in `frontend/src/config/betaFeatures.ts` and hide behind `betaFeaturesEnabled` (admin_settings column, default `false`). **That registry is the list — do not restate it here.** Each entry carries `why` and `returnsWhen`; a test fails when either is missing. Un-gating deletes the entry AND every `isFeatureVisible` call it named. The flag is instance state, never persisted client-side (`partialize` in `settingsStore.ts`). A `returnsWhen` that has come true is a reason to ask the owner, not a licence to ship.
- **Map colour modes (since 2.4.0)** — flight and cruise colouring are explicit modes (`lib/flightColor.ts`, `lib/cruiseColor.ts` + their Zustand stores). Layers AND the legend resolve colours through these stores — never hardcode an arc colour or legend swatch, never let a view/tab decide the mode implicitly.
- **Domain gating** — every new page/feature checks `useEnabledDomains()` on the frontend; every new parser target registers in `backend/src/shared/domains.ts` and its mirror `frontend/src/shared/domains.ts`. Shared code paths iterate `AVAILABLE_DOMAINS`, never `enabledDomains.includes('flight')`.
- **Shareable entry types are one registry** (since 2026-10-16) — `backend/src/services/sharing/shareTypes.ts`. A domain added to `shared/domains.ts` is classified in `DOMAIN_SHARING` (shared, or why not); a table with a `share_key` column needs a `SHARE_TYPES` entry and an adapter, or `shareTypes.test.ts` fails. Every write to a shareable table propagates or carries `// share-exempt: <reason>` within the two lines above it.
- **Cruise stops (3-state invariant)** — a stop is exactly one of: **matched port** (`portId` set, `isAtSea = false`, `unresolvedPortName = null`), **sea day** (`isAtSea = true`, `portId = null`, `unresolvedPortName = null`) or **unresolved port** (`portId = null`, `isAtSea = false`, `unresolvedPortName` non-empty). Zod (`schemas/cruise.ts`) rejects anything else. An unresolved stop counts as a port call but has no coordinates, so it is excluded from legs/distance/map. `dayNumber` is the day of the cruise, not a list position (owner, 2026-09-19, forgejo#126; `components/Cruise/cruiseDayNumbers.ts`).
- **Marnet shipping-lane router** — the Dockerfile must copy `backend/data/marnet/marnet.geojson` into the image, or the first cruise request throws ENOENT.
- **Airline logos (chain since 2.5.0)** — `resolveAirlineLogo` (`backend/src/services/airlineLogo/airlineLogoService.ts`) falls through logostream → vendored → kiwi → Daisycon. **A tier returns `null` on a miss, NEVER a placeholder** — the whole chain rests on that. The frontend renders the tile **bare** (`AirlineWordmarkCell.tsx`): a plate painted behind a tile with its own background shipped an invisible logo in 2.5.0-beta.1 while every unit test passed, so changes here get a browser look, not just green tests. In the disk cache a FAILED refresh writes only `lastAttemptAt`, never `fetchedAt`.
- **Immich albums** — link mode stores zero bytes (ownership- and membership-checked proxy, `routes/immich/assetProxy.ts`); import mode downloads originals as `TripPhoto` rows, idempotent via the `(tripId, immichAssetId)` unique index. Deliberate, do not "fix": (1) `POST /resync` checks `isImportInFlight(linkId)` and resolves the connection **before** resetting the job row to `pending` — the reverse order clobbers a live job and strands it forever. (2) An ENV-provided connection counts as **shared** (`isShared = source !== "user"`). (3) Every Immich error body uses the fixed kind vocabulary `notConfigured|unreachable|auth|notFound|protocol|invalidUrl` that `immichFailureKind()` parses; prose in `{error: …}` degrades to a generic toast.
- **Egress depends on who owns the connection** (forgejo#411, `services/egress/privateTargets.ts`; Immich and Dawarich) — the admin-global tier, ENV and an admin's OWN connection keep LAN access; an ordinary account's own connection reaches public addresses only (`invalidUrl`, code `PRIVATE_TARGET`), every request re-checks the URL and pins DNS, admin status is read per resolution, redirects are never followed (a 3xx is `protocol`), and the asset proxy forwards only `image/*` / `video/*` bodies. Why: otherwise any account could make the server fetch from the operator's LAN.
- **Comparison is two features since 2026-10-16** — `/compare` is a leaderboard of server-built totals (`services/comparison/**`, one `LeaderboardConsent` per direction); across servers they travel Ed25519-signed but NOT end-to-end encrypted (owner decision 2026-10-16), and `leaderboardSnapshotSchema` has no field that can hold a record. Full records travel only through the device-encrypted transfer at `/encrypted-share` (beta key `encryptedShare`), which the leaderboard must never import. A comparison consent is NOT a `ShareConsent`.
- **Two-factor and passkeys are two DIFFERENT trades** — read this before touching either. TOTP (`routes/auth/twoFactor.ts`) is a second factor on top of the password; its branch in `routes/auth.ts` must stay **ABOVE** the `mustChangePassword` branch — otherwise an account with both flags gets a `change_token` on the password alone, which is a full account takeover. A test pins the ordering; do not "tidy" it. A passkey (`routes/auth/passkeys.ts`) *replaces* the password AND satisfies two-factor, which is only sound because both ceremonies demand `userVerification: "required"` and pass `requireUserVerification: true`. **Relaxing that to `"preferred"` silently converts the passkey route into a 2FA bypass.** Sign-in is username-less on purpose (no `allowCredentials`); the rpId is an explicit admin setting, never guessed from the `Host` header (a credential is bound to one rpId forever); `passkeyUnavailableReason()` explains an unusable setup, and the login button also checks `window.isSecureContext`.
- **Outbound calls go through the external-services catalogue** — `backend/src/services/externalServices/catalogue.ts` names every service a server reaches with its `enabled` binding; a call that bypasses it is a bug (forgejo#392). Two kinds of default (owner decision 2026-11-15): **accounts and paid or personal-data services are off until switched on**; **public data the app needs to work is on by default** (airport data, timetables, geocoder, map tiles, logos), each still with its switch and under the internet master switch. A new service picks its kind explicitly.
- **Writing into someone else's data, or sending a location out, asks per item first** (owner, 2026-11-24/-25) — a suggestion plugin's `maintenance/apply` and `undo` need a single-use ticket from `maintenance/confirm`, bound to exactly the values the user saw (`services/plugins/contract.ts`, `suggestionPluginMaintenance.test.ts`). Outbound use of an account's location data (AI help for a stay, map matching) answers `409 CONFIRMATION_REQUIRED` with a disclosure before anything leaves (`services/externalServices/useConsent.ts`); a confirmation is bound to its target. The admin's catalogue switch and the account's confirmation are two gates.
- **PhotoPrism is the source of truth for photo links; Immich is its subset** (owner, 2026-11-26) — period links and album proposals read PhotoPrism whenever it is connected, and an Immich photo that PhotoPrism also has is dropped (`photoLinking/dedupe.ts`). A trip stores references only, never bytes; a failing source is named in `failures` and never silently shortens the list (`tripPhotoLinks/mergedPhotos.ts`).
- **The plugin contract is exported, and `externalRef` is an object** — `packages/travstats-plugin-template/contract/v1.schema.json` is generated from the server's OpenAPI components; `plugins/__tests__/contractSchema.test.ts` fails when the two differ or a `$ref` does not resolve. `externalRef` is a plain string (means `{id}`) or `{id, label, fields}`; a plugin-fed list holds only places of ACCEPTED suggestions. Additive changes only; an unknown field is ignored on both sides.
- **Heavy work takes a slot** — nightly schedulers run through `runHeavyJob` (`services/jobs/heavySlot.ts`): one at a time, and a job whose previous run is still waiting is skipped. File imports and the archive restore take the import write slot (`travtrack/imports/writeSlot.ts`); an import's cursor is committed with every batch. A new cron that skips the slot fails `heavySlot.test.ts`.
- **The pool carries its own timeouts** — `services/db/sessionTimeouts.ts`: 30 s `statement_timeout` and 5 min `idle_in_transaction_session_timeout` per app connection (`DB_STATEMENT_TIMEOUT_MS`, `DB_IDLE_IN_TRANSACTION_TIMEOUT_MS`, 0 = off). A job with a known long statement raises its limit with `SET LOCAL` inside its transaction, so the raise never leaks onto a pooled connection.
- **The recovery key is a gate, not a nudge** — the backup carries credentials encrypted under the instance key and deliberately NOT the key (`services/backup/recoveryKey.ts`). With a WebDAV target and an unconfirmed (or since replaced) key, every admin meets a blocking dialog (`RecoveryKeyGate`); ordinary accounts never do, and backups keep running. Reveal is POST-only behind a fresh re-authentication, confirm takes only the LAST FOUR characters, the key never reaches a log line, an error body or the database, and a restore checks the key against the archive's fingerprint before it writes anything.
- **Every `/api` response is `Cache-Control: no-store` by default** — one middleware in `index.ts`, above the health route. A security boundary, not a perf tweak: beta UAT caught Cloudflare serving an authenticated per-user GET (`/auth/passkeys`) across sessions from a shared edge cache. Handlers that legitimately cache (airline logos, the Immich asset proxy) set `Cache-Control: private, max-age=…` themselves. Never add a blanket cacheable header to `/api`; a new caching endpoint uses `private`, never `public`.
- **express-rate-limit 8 reads your `keyGenerator`'s source** (#294) — a raw `req.ip` key without `ipKeyGenerator` logs `ERR_ERL_KEY_GEN_IPV6` at build time and hands one IPv6 host a fresh bucket per request. `userOrIpKey` in `middleware/rateLimit.ts` masks to /56; `rateLimit.ipv6.test.ts` checks it. A new limiter with its own key function must do the same.

## Rules — enforced, and merely practised

The split is the point. An **enforced** rule has a named check that fails; a
**practised** one holds only while someone remembers it. Do not move a rule
into the first list without naming its check, and do not read the second list
as decoration — it is where the properties worth the most currently live.

### Enforced

| Rule | Check |
|---|---|
| `any` is forbidden — **frontend only** | `@typescript-eslint/no-explicit-any` (error, via `tseslint.configs.recommended`) + `eslint . --max-warnings 0`. The backend sets it to `'warn'` and runs bare `eslint src`, so a backend `any` passes. `.d.ts` is exempt on purpose. |
| No unused variables (`^_` opts out) | same two eslint configs — error on the frontend, warn on the backend |
| The tree is Prettier-formatted — code, config and YAML; `.prettierignore` names each exclusion and why | `prettier --check .` from the root (`format` job in `.github/workflows/ci.yml`, `npm run format:check`) plus a `prettier --write` pre-commit hook. The whole-tree formatting commit (`51348f58`) is in `.git-blame-ignore-revs` — run `git config blame.ignoreRevsFile .git-blame-ignore-revs` once per clone |
| DE and EN move together | `frontend/src/i18n/__tests__/localeKeyParity.test.ts` — reads the namespace list from the filesystem, so a new namespace is covered the day it is added, and keeps no allow-list |
| No source file over 800 lines | `scripts/check-file-size.mjs` (`npm run check:size`) |
| Coverage does not fall below its recorded figure | `scripts/check-coverage.mjs` vs `scripts/coverage-baseline.json` — required in both the Vitest and the Jest job. The recorded figures live in that file and only there (forgejo#62) |
| `schema.prisma` agrees with `prisma/migrations` | `backend/scripts/check-schema-drift.ts` (`npm run check:drift`, root or backend) — replays the migrations into a shadow DB (`--from-migrations`), so the answer does not depend on which branch your dev database last saw |
| No NEW axe (WCAG 2.x A/AA) violation on the main routes, and no fixed one left in the list — a ratchet | `e2e/a11y.ratchet.spec.ts` vs `e2e/a11y.baseline.json` (`Accessibility ratchet (axe)` step of the `e2e` job in `ci.yml`). Per route and rule id it fails on more nodes than recorded and on an entry that no longer violates; `A11Y_UPDATE=1` rewrites the baseline and refuses to raise it. Today: the logo link and the account button name their visible text wrongly (`label-content-name-mismatch`, every route) and dimmed-off domain rows lack contrast |
| Every served endpoint appears in the OpenAPI spec | `backend/src/__tests__/openapi.coverage.test.ts` vs `services/openapi/pending.ts` |
| Every documented 200 carries a JSON schema | `backend/src/__tests__/openapi.responseSchema.test.ts` vs `openapi.responseSchema.baseline.json` |
| Every beta gate key is registered, with a reason and an un-gating condition | `frontend/src/__tests__/config/betaFeatures.test.ts` — source-scans for `isFeatureVisible("…")` |
| `/api` answers `no-store` unless a handler opts into `private` | `backend/src/__tests__/apiNoStore.test.ts` |
| A frontend test reaches no network, and renders no NEW `act(...)` warning | `frontend/src/__tests__/setup.ts` — the network half fails outright; the act half is a ratchet against `consoleActBaseline.json` (34 files frozen 2026-09-15). It does not fail on a stale entry, on purpose: an act warning is timing-dependent, so that half would be flaky. |
| 2FA is asked before a forced password change | `backend/src/routes/__tests__/twoFactor.login.test.ts` — "asks for the second factor even when a password change is also due" |
| No private key, no conflict marker, no >15 MB blob in a commit | `.pre-commit-config.yaml` |
| A router answers in ONE response shape — bare or `{success, data}` — per `docs/adr/0001-api-response-shape.md` | `backend/src/__tests__/apiResponseShape.ratchet.test.ts` vs `apiResponseShape.baseline.json` — a new router file must be assigned a family; a bare-family router gains no envelope; the twelve frozen leaks only shrink |
| The leaderboard never imports the encrypted share | `frontend/src/components/encryptedShare/__tests__/separation.test.ts` |
| The leaderboard metric catalogue is the same on both sides | `frontend/src/shared/__tests__/comparisonMetrics.mirror.test.ts` |
| Every readiness check has an evaluator, unique id and resolvable action; every update note has an action or a reason; the catalogue is byte-identical on both sides, its copy exists in DE and EN, and every address lands on the page it names | `backend/src/services/readiness/__tests__/readiness.contract.test.ts` + `frontend/src/shared/__tests__/readinessCatalogue.mirror.test.ts` |
| Nothing outside `shared/time/` reads the host's zone — host-local `Date` getters/setters, `new Date(y, m, …)`, `toLocale*String`/`Intl.DateTimeFormat` without `timeZone`, date-fns `format` / date-fns-tz, and the clock in status files (ADR 0002, D6) | `scripts/eslint/timeRules.mjs` — `time/no-host-local-date`, `time/no-zoneless-format`, `time/no-zone-library`, `time/no-ambient-now` — as errors in both eslint configs. Both trees reached zero offenders in phase 4 and their `eslint-suppressions.json` files are gone, so a new offender fails outright; a tree that ever needs to freeze offenders again uses ESLint bulk suppressions in its own `eslint-suppressions.json` (a fixed one leaves a stale entry that fails until `--prune-suppressions`). Rules and ratchet tested in `frontend/src/__tests__/lint/timeRules.test.ts` |
| A test's verdict does not depend on the host's zone | `frontend-tests-tz` / `backend-tests-tz` in `.github/workflows/ci.yml` re-run (the Forgejo workflow, written by Paperclip, does not carry them — owner, 2026-09-27) the suites under `TZ=Pacific/Kiritimati` and `TZ=America/St_Johns`; `scripts/check-tz-ratchet.mjs` vs `scripts/tz-failures-baseline.json` fails on a new failure and on a listed test that now passes |
| Server and web answer every time question the same way | `shared/time/vectors.json`, run by `backend/src/shared/time/__tests__/vectors*.test.ts` and `frontend/src/shared/time/__tests__/vectors.test.ts`, each also under the two odd zones |
| Every table with a `share_key` column is a registered shareable type, every domain is classified, every type has an adapter and is named in the DE+EN inbox, every fact field has a DE+EN label | `backend/src/services/sharing/__tests__/shareTypes.test.ts` |
| Every write to a shareable table propagates or names its reason at the call | `backend/src/services/sharing/__tests__/propagate.writePaths.test.ts` |
| Inline help is one line — help keys ≤ 120 characters, legends/notes/empty states ≤ 140, `…More` and settings-row `h` ≤ 400; warnings and errors are shortened, never hidden | `frontend/src/i18n/__tests__/inlineHelpLength.test.ts`; exceptions only through `inlineHelpLength.baseline.json` with a reason (today: the usage-statistics consent text) |
| No nightly cron runs outside the heavy-job slot | `backend/src/services/jobs/__tests__/heavySlot.test.ts` |
| The exported plugin contract equals the server's components and every `$ref` in it resolves | `backend/src/services/plugins/__tests__/contractSchema.test.ts` |
| A plugin write needs the confirmation ticket for exactly the shown values | `backend/src/routes/__tests__/suggestionPluginMaintenance.test.ts` |

Six of these are **ratchets** carrying a list of today's offenders — file
size, OpenAPI coverage, OpenAPI response schemas, response-shape leaks, the
time lint suppressions and the odd-zone failures. Each
fails on a _stale_ entry as well as a new one, so the list can only ever
shrink. The act ratchet is a seventh and the one exception: it fails on a new
offender but only PRINTS on a stale entry, because the thing it measures is
timing-dependent and a flaky guard is worse than a weak one. The coverage
ratchet is an eighth and holds a number rather than a list: a fall of more than
0.25 pp fails, a rise only prints a request to `--update`, and `--update`
refuses to lower. The frontend figure counts EVERY source file
(`coverage.include`), untested modules included.

**Where they run.** Pre-commit hooks, `ci.yml` (typecheck + lint for both trees, Vitest, Jest,
Prettier, `check:size`, `check:drift` as required jobs) and `security.yml` (`npm audit` on
production deps as the gate, Trivy as a report; on every push to `main` and weekly). GitHub code
scanning and CodeQL default setup are off (owner, 2026-10-25); Dependabot alerts, security
updates and secret scanning are on. A red job is never normal.

**The 800-line number is ratified** (owner, 2026-09-05). Files already over it
are frozen in `scripts/file-size-baseline.json`: a listed file may shrink,
never grow, and leaves the list at 800 or below — `--update` refuses to raise
an entry. A postgis or partial-index diff from `check:drift` is a real signal, not noise.

### Practised, not enforced

Nothing fails when these break. They are also the candidate list for the next
check.

- **Abstention is a result.** A value that cannot be derived is null or absent, never zero. `shared/flightDuration.ts` states it: "`null`, not 0 — a zero would silently drag every average down, which is the bug this file exists to end". No best/worst over a sample under three; no delta on a set that has no comparison.
- **A counting rule has exactly one home.** `shared/lodgingCounting.ts` owns "does this stay count" (owner rule: not until check-out is past); `shared/placeCounting.ts`, `shared/flightCounting.ts`, `shared/statusDerivation.ts`, `shared/flightDuration.ts` and `utils/continents.ts` own their questions. Most are mirrored backend↔frontend with a "change both together" header, and **nothing checks the mirrors**.
- **Comments justify, they do not describe.** A good one names the defect that appeared when the code was the other way, and what it measured (`airportLookup.ts` on merge precedence: "measured at 242 of 878 airport references on a real account"). A comment restating the line below it is noise.
- **Never document an invariant you do not test.** The claim follows the test, never the other way round — an empty spec beats a confident one, because a documented but untested invariant is believed and then silently false.
- **A visible change goes in the changelog, even when it is a fix.** Each entry is a sentence a user would recognise, then the cause — "**A backup no longer loses every photograph.** The file archive carried three of the six upload directories". Never "various improvements".
- **A bounded query bounds the work, not the scan.** `take`/`skip` belong in the Prisma call, and a bound needs a total ordering (hence the tie-breaker in `routes/flights.ts`). Where the sort key is derived, the order is sort-then-slice and says so (`routes/lodging.ts`). Unevenly held: `/stats/routes` and `routes/achievements.ts` load the full set and `.slice()` in JS.
- **Every behaviour change ships with a test that fails without it.** Not test-first — the guard lands beside the change and names the bug in its title. Where a test cannot see the thing (layout, a logo), say so and look in a browser.
- **A failure must reach the user as itself — four defect classes** (found 2026-09-26, about forty cases across all domains, all with green suites because each test mocked the happy path):
  1. _A picker offers a subset_ — built from a derived collection (stays) instead of the entity (lodgings), so anything without the derived row cannot be found.
  2. _A choice does not carry its data_ — picking an entity must bring coordinates, name, country, time zone and ids into the form.
  3. _A provider failure becomes silent success_ — an adapter returning `null`/`[]`, a 200 with a fallback, a dialog calling `onSaved()` without reading the result, a client timeout shorter than the server's work. Every failure (network, 4xx/5xx, 429, auth, quota, timeout, disabled, no result) gets its own reason and the UI says it; work that can outlast the client runs as a job (`services/jobs/jobRegistry.ts`) the client polls.
  4. _A re-derivation destroys good data_ — an edit re-fetches geometry, an FX snapshot or weather only when its inputs changed, and a failed re-fetch keeps the stored value.

  Two relatives: a server's English error string shown raw in the German UI (send a stable code, map it to DE/EN copy), and local-calendar logic done in UTC. **The test for a picker, a form or an external call drives the failure path and asserts what the user sees.**

- **Zod at every boundary; no `console.log`; `async/await` in new code, and a `.then()` only with a failure path the user can see; spread instead of mutation; `strict: true`.** None of them checked (`no-console` is `'off'` in the backend eslint config). The `.then()` rule was narrowed on 2026-10-30 (forgejo#385): the bug is the `.then(set).catch(log)` idiom that swallows a failure, not the syntax. No mass rewrite; a touched handler converts to `try/await/catch`.

### Global rules this project deliberately does not follow

`~/.claude/rules/common/*` lives outside this repo and cannot be corrected
from it, so the divergence is recorded here.

- **Repository pattern** — Prisma is called from routes and services directly; single-source-of-truth work happens in `shared/*` instead.
- **The `{success, data, error}` envelope on every response** — this API has two shapes, one per router family (bare for flights/stats/auth/settings, enveloped for lodging/places/cruises/imports). Settled on 2026-09-05 in `docs/adr/0001-api-response-shape.md`: both stay, a router never mixes them, a new router declares its family in the ratchet baseline.
- **"TDD is MANDATORY, write the test first"** — replaced by the weaker, truer rule above: every behaviour change ships with a test that fails without it. Order is not the point.
- **80% minimum coverage** — the floor is the ratchet at the measured figure (`scripts/coverage-baseline.json`), not a target; a fixed 80 would reward tests written to move a number.

### Open — do not settle these in passing

- **Which CI gates a merge.** Since 2026-09-25 there are two: GitHub Actions
  (`.github/workflows/ci.yml`, described above) and the homelab Forgejo runner
  (`.forgejo/workflows/ci.yml`, written by Paperclip, which is out of service
  since 2026-09-27; the runner itself still runs). Until the owner decides, a merge
  needs both green — a second red job that everyone learns to ignore is how
  the database jobs stayed broken unnoticed in September.
- **Design-system decisions of 2026-09-05** — thirteen, each with the owner's answer, in `ClaudeDesign/handoff/2026-09-05-web-redesign-rueckmeldung.md` §9; read that table before re-opening any. Reversed since: `domainColors` is out of beta (2026-09-09); the dashboard domain strip is hidden (2026-09-28) while the `/dashboard/:tab` routes stay, because `TAB_MODE_REGISTRY` keys modes by tab.
- **The web build is drawn for iPads.** The phone is the Companion's job
  (owner, 2026-09-28), so a phone-width regression is not a release blocker
  while a tablet one is.
- **Touch sizing follows the POINTER, not the width** (`useCoarsePointer`) — a tablet is wide and finger-operated at once. The sheet/dropdown choice still follows the width (`useIsPhoneViewport`).

## Version

Source of truth: `backend/VERSION`.

Version bumps and changelog entries are managed by the `/deploy` skill
— do not edit them manually.

## Security

How it is built (facts): JWT in an HttpOnly cookie, never `localStorage`;
Zod schemas at every boundary, in `backend/src/schemas/`; Prisma everywhere,
so no hand-built SQL; React's own escaping and no `dangerouslySetInnerHTML`;
`express-rate-limit` on auth and expensive endpoints. Secrets come from a
gitignored `.env`, and the JWT/encryption keys are generated on first boot into
`/app/data/secrets/` (a subdir of the single data volume).

Of these, only two are checked: `detect-private-key` in
`.pre-commit-config.yaml` stops a key entering a commit, and
`apiNoStore.test.ts` holds the `Cache-Control` default. The rest is practised.
`scripts/security-scan.sh` is a sweep you run, not a gate.

Security findings: `PENTEST_FINDINGS.md` (when present).

## Testing

The per-tree commands are in **Build Checks** above. E2E: `npx playwright test` (needs a running
dev server). Everything at once: `bash scripts/run-tests.sh`.

## Monitoring & Logs

- Logs in `data/logs/` (`app.log`, `error.log`, `http.log`, `parser*.log`); Pino structured JSON, `LOG_LEVEL` controls verbosity.
- Health check: `GET /api/v1/health`.

## Serena — Code Intelligence

Serena (MCP server `serena`) gives symbol-level navigation. Before editing a function, class or
method, run `find_referencing_symbols` on it and report the affected callers (blast radius).
Prefer `get_symbols_overview` / `find_symbol` over reading whole files, Grep for plain text, and
`rename_symbol` for renames.

## Git remotes — Forgejo and GitHub (since 2026-08-01)

**What goes where is one global rule: `~/.claude/rules/common/git-workflow.md`, "GitHub vs.
Forgejo"** — Forgejo holds everything, GitHub only the product. It is not restated here.

- **Remote names differ per host — read `git remote -v` before pushing or claiming a push.** On lisbeth the GitHub remote is `github`, the Forgejo remote (`ssh://git@<forgejo-host>:2222/dennis/TravStats.git`) is `forgejo`, and `origin` is a second name for Forgejo. Where this file writes `origin`, it means the GitHub remote.
- **Push rule:** ALWAYS `git push forgejo --all` and `git push forgejo --tags`; to the GitHub remote only what that rule allows (`main`, release tags).
- **Files `.gitignore` excludes here** (`AGENTS.md`, `CLAUDE.local.md`, `roadmap.local.yaml`, `ROADMAP.local.md`, pentest notes) live in the companion repo **`TravStats-local`** on Forgejo, checked out next to this repo (`../TravStats-local`).
- **`CLAUDE.md` is still tracked in this repository** and is not mirrored into `TravStats-local` (a third copy only drifts). Under the 2026-12-05 rule it does not belong on GitHub; a separate audit decides what moves and when — until then, change nothing about what GitHub carries.
- **Run `../TravStats-local/sync-local-mirror.sh pull` at session start and `push` at session end, on every machine** (`status` shows who is ahead). A `git pull` never carries these files. The script aborts instead of copying when both sides moved. Not mirrored on purpose: `README.md`, `.roadmap/*`, `.claude/settings.local.json`, `.claude/worktrees/*`.
- **Secrets belong in neither** — Infisical (self-hosted secrets manager) holds them. Full concept: `docs/git-konzept.md` in the CC repo.

## Brand: `<abrechen2 />` (mandatory)

Everything published from here carries the `<abrechen2 />` wordmark linking to
https://www.abrechen2.de/ (EN `/en/`); full rule and brand guide:
`~/.claude/rules/common/branding.md`. **Here:** the About section of the web app shows the
credit, travstats.de shows it in the footer (TravStatsWeb `A2Credit.astro`). Imprint and privacy
policy live on www.abrechen2.de — https://www.abrechen2.de/travstats/datenschutz/ (also the App
Store privacy URL for the Companion).
