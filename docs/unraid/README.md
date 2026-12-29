# TravStats on Unraid

Community Apps templates for TravStats live in their own dedicated repo
(Unraid CA submission rules require it):

👉 **[github.com/Abrechen2/docker-templates](https://github.com/Abrechen2/docker-templates)**

Two XMLs are published from there. The `my-` prefix is Unraid's convention
for user-added templates and is part of the filename:

- [`my-travstats.xml`](https://raw.githubusercontent.com/Abrechen2/docker-templates/main/my-travstats.xml)
- [`my-travstats-db.xml`](https://raw.githubusercontent.com/Abrechen2/docker-templates/main/my-travstats-db.xml)

This page covers the install order and the containers TravStats depends on.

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
