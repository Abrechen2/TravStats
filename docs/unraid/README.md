# TravStats on Unraid

Community Apps templates for TravStats live in their own dedicated repo
(Unraid CA submission rules require it):

👉 **[github.com/Abrechen2/docker-templates](https://github.com/Abrechen2/docker-templates)**

Two XMLs are published from there. The `my-` prefix is Unraid's convention
for user-added templates and is part of the filename:

- [`my-travstats.xml`](https://raw.githubusercontent.com/Abrechen2/docker-templates/main/my-travstats.xml)
- [`my-travstats-db.xml`](https://raw.githubusercontent.com/Abrechen2/docker-templates/main/my-travstats-db.xml)

This page covers install order, dependency containers, and how the templates
reach the CA feed.

## Install on an existing Unraid box

TravStats is a single-container app but **requires** a separate PostGIS
database. A local Ollama LLM container is optional but recommended for email
import.

Both containers sit on the default `bridge` network and talk **through the
Unraid host**, not to each other directly: the TravStats template ships
`--add-host=host.docker.internal:host-gateway`, and every cross-container
address below is `host.docker.internal:<published-port>`. Docker's default
bridge has no DNS, so container names such as `travstats-db` do **not**
resolve — that is why the database must publish its port on the host.

### 1. Install PostGIS

Use our companion template
[`my-travstats-db.xml`](https://raw.githubusercontent.com/Abrechen2/docker-templates/main/my-travstats-db.xml)
(**Apps** tab → search **travstats-db**) — it pre-fills the container name,
DB name, user and the published host port `5432`, so the default
`DATABASE_URL` in the TravStats template matches without extra editing. Just
pick a strong password (`openssl rand -base64 32`) and keep it for step 3.

If you prefer to install PostGIS manually instead, use image
`postgis/postgis:15-3.4` with:
- **Container name:** `travstats-db`
- `POSTGRES_DB` = `flights`
- `POSTGRES_USER` = `flights`
- `POSTGRES_PASSWORD` = *(strong — `openssl rand -base64 32`)*
- `PGDATA` = `/var/lib/postgresql/data/pgdata`
- Persistent volume mapped to `/mnt/user/appdata/travstats-db`
- Port `5432` **published on the host** — TravStats connects through it

Plain `postgres:15` does **not** work — TravStats migrations require the
PostGIS spatial extension.

**Sizing PostGIS.** Unraid sets no memory limit, and Postgres' defaults assume
a tiny machine. Put the settings into the PostGIS container's
**Post Arguments** (advanced view), for example on a box with plenty of RAM:

```
-c shared_buffers=1GB -c effective_cache_size=4GB -c work_mem=16MB -c maintenance_work_mem=512MB -c jit=off -c wal_compression=on -c max_wal_size=4GB -c shared_preload_libraries=pg_stat_statements -c track_io_timing=on
```

Values per box size, the SSD-only `random_page_cost` and how to switch on
the slow-query list (`pg_stat_statements`) are in
[docs/ops/postgres-tuning.md](../ops/postgres-tuning.md). TravStats itself
sizes its Node heap from the RAM it sees (logged at boot as `Node heap: …`);
set `NODE_MAX_OLD_SPACE_MB` to pin it.

### 2. (Optional) Install Ollama

1. **Apps** tab → **Ollama**
2. Persistent volume to `/mnt/user/appdata/ollama`
3. Keep port `11434` published on the host
4. Inside the container console, pull the default model:
   ```sh
   ollama pull gemma3:12b
   ```

### 3. Install TravStats

1. **Apps** tab → search **TravStats**, click **Install**
2. In `DATABASE_URL`, replace only the `CHANGEME` part with the password
   from step 1 — the rest of the prefilled value already matches the
   companion template:
   `postgresql://flights:<your-password>@host.docker.internal:5432/flights`
   *(If PostGIS publishes a different host port, adjust `:5432` to match.)*
3. Apply. When the container is healthy, open
   `http://<unraid-ip>:<port>/setup` — the first-run wizard captures
   instance name, public URL, user cap and registration mode. Everything
   else (API keys, backup schedule, WebDAV, Ollama endpoint + model) is
   configurable from **Admin → Settings** in the UI after login. On
   Unraid, point Ollama at `http://host.docker.internal:11434` from the
   admin UI if you installed the CA in step 2.

The JWT secret and encryption key are auto-generated on first boot and
persisted inside the `/mnt/user/appdata/travstats/secrets/` subdirectory
of the main data volume — one mount, no separate secrets share to worry
about.

**Publishing it through Nginx Proxy Manager?** Leave **Cache Assets** off on
that proxy host. It caches any URL ending in `.png`, `.jpg`, `.js` … for
everyone, ignoring the app's `no-store`, and strips that header before
Cloudflare sees it. See [Behind a reverse proxy or CDN](../operations.md#behind-a-reverse-proxy-or-cdn).

## Upgrading

Pulling a newer TravStats image takes a database snapshot into
`/mnt/user/appdata/travstats/backups/` before any migration runs, and
**refuses to start if it cannot take one**. Nothing is migrated in that case:
the old image still works against the database.

On Unraid the cause is almost always the split setup this page describes —
TravStats and PostGIS are two separate containers, so their versions move
independently. `pg_dump` cannot dump a server NEWER than itself, so updating
the PostGIS container to a new major while TravStats still ships the older
client stops the upgrade. Update TravStats first, or pin PostGIS.

The log names both versions. To upgrade without a snapshot, add
`SKIP_PRE_MIGRATION_BACKUP` = `true` to the TravStats container's variables
(**Edit** → **Add another Path, Port, Variable…** → *Variable*), start it,
then remove the variable again. Only the literal `true` counts. Take your own
backup from **Admin → Settings → Backups** first.

## Template maintenance (for the maintainer)

The canonical template URLs — the ones the CA feed reads — are:

```
https://raw.githubusercontent.com/Abrechen2/docker-templates/main/my-travstats.xml
https://raw.githubusercontent.com/Abrechen2/docker-templates/main/my-travstats-db.xml
```

There are no copies of these XMLs in this repo, deliberately: two sources of
truth drift, and the drifted one is the one a stranger installs from.

### Community Apps feed

`Abrechen2/docker-templates` is **already registered** in the CA feed as
*"Abrechen2's Repository"* — no per-template PR is needed. CA re-scrapes the
repo periodically, so a pushed change to an XML reaches the store on its own
within hours; users then see it after their next Apps refresh.

To verify what CA actually serves — as opposed to what the repo says —
read the live feed rather than trusting the template:

```sh
curl -s https://raw.githubusercontent.com/Squidly271/AppFeed/master/applicationFeed.json \
  | python3 -c "import json,sys; \
      [print(a['Name'], a.get('Icon')) for a in json.load(sys.stdin)['applist'] \
       if 'travstats' in a.get('Name','').lower()]"
```

Reviewer feedback on submission, if it ever comes up again, has historically
asked to pin a specific image tag instead of `latest`, and to confirm
`Privileged=false` is enough.

### Icon

The brand mark is **vendored into the template repo**, source design in
[`icon.svg`](https://raw.githubusercontent.com/Abrechen2/docker-templates/main/icon.svg)
(byte-identical to `docs/images/logo.svg` here). Template and icon live in
the same repo on purpose — the `<Icon>` URL then cannot be broken by a
restructure of the application repo.

**`my-travstats.xml`'s `<Icon>` points at
[`icon.png`](https://raw.githubusercontent.com/Abrechen2/docker-templates/main/icon.png),
not the SVG** (since 2026-09-27). Found by a tester: `icon.svg` sets its "TS"
/ "V1.0" labels in `font-family="Inter, ..."` / `"ui-monospace, ..."` —
Unraid's own SVG→PNG icon-cache renderer has no access to those fonts and
produced illegible text on his box, even though the URL itself resolved
correctly (200, `image/svg+xml` — the historical branch-case trap below was
ruled out first). `icon.png` is the same design rendered once with the text
already baked to pixels, so no renderer's font availability matters again.
`icon.svg` stays in the repo as the editable source.

`my-travstats-db.xml` and the Community Apps author profile (`ca_profile.xml`)
point at PNGs as well (since 2026-10-10):
[`icon-travstats-db.png`](https://raw.githubusercontent.com/Abrechen2/docker-templates/main/icon-travstats-db.png)
and `icon.png`. The profile had still pointed at `icon.svg` — the one with the
font-dependent labels, so the same failure as above. The database icon draws no
text and was not broken; it was rendered to PNG the same way (120 × 140 on its
own background) so that every icon URL serves one format and nobody has to
re-check which SVGs are safe. The SVGs stay as the editable sources.

Around 120 of the ~4100 apps in the CA feed ship an SVG icon at all, so SVG
generally works there — this was one SVG with a font dependency, not a
reason to distrust SVG icons in general. A PNG on a non-transparent
background is only worth producing for looks otherwise — the current mark
is 120 × 140, so Unraid's square tile letterboxes it.

**The trap that already cost us a logo:** the `<Icon>` URL pointed at branch
`Main` on `Abrechen2/TravStats` while the default branch is `main`.
`raw.githubusercontent.com` is case-sensitive, so it returned 404 and CA
listed TravStats with no logo — silently, because nothing validates an icon
URL. After changing any URL in a template, curl it:

```sh
curl -sI -o /dev/null -w '%{http_code} %{content_type}\n' "<url>"
```
