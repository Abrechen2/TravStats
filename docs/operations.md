# Running TravStats: configuration, proxy, updates

The [README](../README.md) has the short install. This page holds what an
operator looks up later. The same topics with screenshots are in the
[documentation](https://travstats.de/docs/operations/).

## Environment variables

Only `DB_PASSWORD` is required. The setup wizard and the admin area hold
everything else.

| Env variable | When to set it | Default |
|---|---|---|
| `DB_PASSWORD` | Always — shared secret between app and bundled Postgres | **required** |
| `VERSION` | Pin a released version or follow stable releases | `stable` |
| `APP_MEMORY_LIMIT` | Size the app for the available memory, especially for large imports | `1G` |
| `APP_PORT` | Different host port | `3000` |
| `DATABASE_URL` | External Postgres instead of the bundled service | *(derived from `DB_PASSWORD`)* |
| `COOKIE_SECURE` | Reverse proxy doesn't send `X-Forwarded-Proto` | *(auto-detected)* |
| `CORS_ORIGIN` | Frontend lives on a different hostname than the API | *(same-origin only)* |
| `TRUST_PROXY` | Another reverse proxy (NPM, Traefik, Caddy …) sits in front — name its address, e.g. `loopback, 192.0.2.10`, or every visitor shares one login rate limit | `loopback` |
| `TZ` | Non-UTC container clock (not recommended) | `UTC` |
| `SKIP_PRE_MIGRATION_BACKUP` | Upgrade even though the automatic pre-upgrade backup cannot be taken — see [Upgrades](#updating-and-backups) | *(unset; only the literal `true` counts)* |

Keep the bundled database on the private Compose network. On an existing NAS
or custom stack, remove the host port mapping for PostgreSQL, including any
automatic mapping of port 5432. The app connects to `db:5432` inside the network.
Retain the production template's dropped capabilities, explicit allowlist,
no-new-privileges setting and log rotation (three 10 MB files per service).
Check effective memory limits after changing the template.

The annotated list is in [`.env.prod.example`](../.env.prod.example).

## Runtime-configurable from the admin UI

Instance name, public URL, user cap and registration mode; flight-data API keys
(encrypted at rest); Ollama endpoint and model; routing; backup schedule and
retention; WebDAV copy; SMTP; logging. TravStats works without any API key —
manual entry and boarding-pass scanning cover the full feature set.

The optional integrations and every admin field are documented under
[Admin panel](https://travstats.de/docs/operations/admin-panel/),
[External services](https://travstats.de/docs/external-services/) and
[Backups](https://travstats.de/docs/operations/backups/).

Maps use OpenFreeMap by default (no key, no server of your own). The map provider
sees the visitor's IP address and the tiles requested; attributions must stay.
Operators may set public https style URLs with `MAP_STYLE_STANDARD_URL`,
`MAP_STYLE_LIGHT_URL`, `MAP_STYLE_DARK_URL` and `MAP_STYLE_VOYAGER_URL` (no
credentials or query strings); `GET /api/v1/map-config` serves them to clients.
Provider terms: <https://openfreemap.org/tos/>.

## External Postgres

If you already run a Postgres server (homelab, managed DB), skip the
bundled `db` service by providing `DATABASE_URL` and removing the `db` and
`depends_on` blocks from the compose file:

```bash
DATABASE_URL=postgresql://user:pass@postgres.lan:5432/travstats
```

## Database role

A fresh install runs the app as an ordinary Postgres role (`flights`), not a
superuser: a one-time init script in the compose file creates the role and the
PostGIS extension, then deletes the password of the bootstrap `postgres`
account, so `DB_PASSWORD` opens the ordinary role only (`postgres` stays
reachable from inside the container via `docker exec`).

An older installation keeps its existing roles. Before reducing privileges,
verify a recent backup, local access as a **separate** database administrator,
ownership of the database and application schema by the app role, and installed
`postgis`, `unaccent` and `pg_trgm` extensions. If the app role is the only
administrator, arrange independent administrator access first. Only then have
that administrator restrict the app role with
`ALTER ROLE flights NOSUPERUSER NOCREATEDB NOCREATEROLE;`.
Backup and restore work with either kind of role.

## Behind a reverse proxy or CDN

Configure the edge proxy to overwrite incoming forwarding headers with the
visitor's actual address and scheme. Set `TRUST_PROXY=loopback,192.0.2.10`,
replacing the example with the exact proxy peer seen by the container.
Avoid trusting whole client networks or a fixed hop count. Verify that two
external visitors appear under distinct addresses. Restrict direct access to
the app port when the proxy is the public entry point.

The bundled nginx disables access logs because private calendar URLs contain
access keys. Apply equivalent filtering to the outer proxy and CDN. HTTPS
pages get HSTS for a year, without subdomains. If the proxy sets its own HSTS
policy, have it replace the upstream header.

**Never let a cache rule apply to `/api/`.** Every API response — receipts,
avatars, photos, documents, exports — belongs to one signed-in user. The app
marks all of them `Cache-Control: no-store` (or `private` where a browser may
keep them), but several common proxy settings ignore that header:

- **Nginx Proxy Manager → "Cache Assets"** caches every URL ending in `.png`,
  `.jpg`, `.svg`, `.js`, `.css` … for 30 minutes, keyed on host and path only,
  ignores the app's `Cache-Control` and `Set-Cookie`, and strips
  `Cache-Control` from the response. Whatever it caches is handed to the next
  visitor, signed in or not.
- **Cloudflare** caches a fixed list of extensions by default (`.pdf`, `.png`,
  `.jpg`, `.zip`, `.gz`, `.csv`, `.xlsx` …). It honours `no-store` — unless a
  proxy in front of the app removed it, which is exactly what the NPM switch
  above does. "Cache Everything" page/cache rules and "Edge Cache TTL"
  overrides ignore the header outright.

The API itself serves no private data at a URL that ends in a file
extension: files live at extension-less URLs (`…/content`, `…/file`),
older URLs answer only with a redirect, and any other `/api/` path ending in a
cacheable extension is refused with a 404. That closes the gap for
extension-based rules, but not for a rule that caches everything. So:

- In Nginx Proxy Manager, leave **Cache Assets** off for the TravStats proxy
  host.
- In Cloudflare, scope any cache rule to exclude `/api/*` — or add a rule that
  bypasses the cache for `/api/*`.
- In any other proxy (Traefik, Caddy, plain nginx), do not put `proxy_cache`
  or an equivalent on `/api/`.

## Updating and backups

**Update:** `docker compose -f docker-compose.prod.yml pull && docker compose -f
docker-compose.prod.yml up -d`. Pin `VERSION` in `.env` to a release tag
(`VERSION=X.Y.Z`) or use `VERSION=stable` for the stable channel. Keep
`rc-latest` and other preview tags on separate test data.

**Service credentials live in the instance settings.** API keys and addresses of
external services (flight data, routing, geocoder, AI providers, Immich, Dawarich,
Strava, WebDAV, federation, ferry positions and the like) are not read from
environment variables. The first start copies each such variable that is still set
into the instance settings (only where the setting is empty, secrets encrypted) and
never reads it again. Manage them under *Einstellungen → Server → Dienste* and
remove them from your compose file.

**A snapshot before every version change.** Starting a version you have not run on
this data before takes a database snapshot BEFORE any migration, into
`/app/data/backups/` as `pre-v<version>-upgrade-<timestamp>.sql`. If it cannot be
taken, the container refuses to start with a `[pre-migration-backup] FATAL` block
naming the cause — nothing has been migrated, and the previous image still runs.
The usual causes: `pg_dump` older than the server (the client must be at least the
server's major version), a renamed database container (`DOCKER_DB_CONTAINER`), or no
free space. To upgrade anyway, set `SKIP_PRE_MIGRATION_BACKUP: "true"` (only the
literal `true` counts), take your own backup first and unset it afterwards.

**Scheduled backups** always run (*Einstellungen → Server → Sicherungen* sets the
rhythm, retention and time zone). An archive holds the database dump, every upload
folder and a metadata file, and **the whole file is encrypted** with the instance key
(2.8.0); an optional **WebDAV** copy (Nextcloud, HiDrive, …) goes off-host. Of the
automatic dumps before an upgrade, only the newest two of release candidates and betas
are kept (*Sicherungen → Erweitert*; 0 keeps everything).

**Save the recovery key.** Since 2.8.0 the whole archive is encrypted with the instance
key, which is deliberately not in it: without the **recovery key** no backup of this
instance can be read. Once an off-site copy exists, administrators are asked to reveal,
store and confirm it; a restore on a new server takes it instead of the key file. Keep it
outside the server, in a password manager.

**Photo libraries are opt-in per account.** An ordinary account uses the admin's shared
Immich or PhotoPrism only when the admin allows it for that account (*Einstellungen →
Server → Benutzer*). Changing the address or login of a connection asks for its password or
key again. See
[Recovery key](https://travstats.de/docs/operations/recovery-key/) and
[Backups & Restore](https://travstats.de/docs/operations/backups/).

## Upgrading existing push registrations

The push ownership migration marks all phones that shared one delivery
address with another pairing. No notification is sent to those addresses
until the phone registers again, even if a different pairing is revoked
in the meantime. Personal reminder preferences remain in place. Opening
the updated Companion online with notifications enabled triggers registration.
If the phone still shows a registration problem, check notification permission
and the server's relay status. Unpairing would discard unsent captures.
