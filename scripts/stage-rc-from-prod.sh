#!/bin/bash
# Clone the Prod database into the RC Server (staging mirror), so a release
# candidate can be validated against real prod data before it ships.
#
#   Prod (travstats-db)  --pg_dump-->  RC Server (travstats-db-rc)
#
# See docs/RELEASE_WORKFLOW.md, stage [3]. Run this BEFORE deploying an RC image
# to the RC Server, so "the RC Server is always a copy of prod (data)" holds.
#
# Postgres auth inside each container is trust over the local unix socket, so no
# password is needed. This is DESTRUCTIVE on the RC-Server DB: it drops and
# recreates every object from the prod dump. Prod is only ever READ.
#
# The defaults target the RC Server. They used to target the beta server — the
# BETA server, which carries app-tester data that no prod clone may ever
# overwrite — from back when the beta box doubled as the RC target. The rename
# happened on 2026-07-04; these defaults did not follow, so every correct run
# depended on the caller remembering three env overrides. Now the defaults are
# right AND a wrong target is refused outright (see the guard below).
#
# Override any value via env, e.g. CT_RC=110 ./scripts/stage-rc-from-prod.sh
# Non-interactive: FORCE=1 ./scripts/stage-rc-from-prod.sh
set -euo pipefail

PVE_NODE="${PVE_NODE:?set PVE_NODE to the Proxmox node hosting the prod and RC containers -- the concrete addresses live in CLAUDE.local.md, deliberately not in this public repo}"
SSH_KEY="${SSH_KEY:-$HOME/.ssh/id_ed25519}"
# HA moves containers between nodes without notice, so prod and the RC need not
# share one: PROD_NODE names prod's node when it differs (default: PVE_NODE).
PROD_NODE="${PROD_NODE:-$PVE_NODE}"
CT_PROD="${CT_PROD:-100}"
CT_RC="${CT_RC:-107}"
DB_PROD_CONTAINER="${DB_PROD_CONTAINER:-travstats-db}"
DB_RC_CONTAINER="${DB_RC_CONTAINER:-travstats-db-rc}"
DB_NAME="${DB_NAME:-flights}"
DB_USER="${DB_USER:-flights}"
DUMP="/tmp/travstats-prod-stage.dump"

# Containers this script must never write to, whatever the caller passes.
# CT_BETA holds the app testers' own data; CT_PROD is the source and read-only.
CT_BETA="${CT_BETA:-106}"

ssh_node() { ssh -i "$SSH_KEY" -o ConnectTimeout=10 -o StrictHostKeyChecking=no "root@$PVE_NODE" "$@"; }
ssh_prod() { ssh -i "$SSH_KEY" -o ConnectTimeout=10 -o StrictHostKeyChecking=no "root@$PROD_NODE" "$@"; }

# --- Target guard: refuse before anything is dumped, moved or dropped --------
# A wrong default was the original bug; a wrong ARGUMENT is just as destructive,
# and nothing downstream would notice. Both are refused here, at the top, where
# no state has been touched yet.
if [ "$CT_RC" = "$CT_PROD" ]; then
  echo "REFUSING: the restore target (CT$CT_RC) is PROD. This would destroy production." >&2
  exit 2
fi
if [ "$CT_RC" = "$CT_BETA" ]; then
  echo "REFUSING: the restore target (CT$CT_RC) is the BETA server." >&2
  echo "  Beta carries the app testers' own data and is never a prod mirror." >&2
  echo "  The RC Server is the default target — run without CT_RC, or pass the right one." >&2
  exit 2
fi
case "$DB_RC_CONTAINER" in
  *-beta|*beta*)
    echo "REFUSING: DB_RC_CONTAINER='$DB_RC_CONTAINER' names a beta database." >&2
    echo "  Expected the RC Server's DB (travstats-db-rc)." >&2
    exit 2
    ;;
esac
if [ "$DB_RC_CONTAINER" = "$DB_PROD_CONTAINER" ]; then
  echo "REFUSING: source and target database container are the same ($DB_RC_CONTAINER)." >&2
  exit 2
fi

# Auto-detect the RC-Server app container (the non-DB travstats container) so we
# can stop it during restore and let its entrypoint re-migrate on restart.
echo "==> Detecting RC-Server app container on CT$CT_RC ..."
APP_RC_CONTAINER="${APP_RC_CONTAINER:-$(ssh_node "pct exec $CT_RC -- sh -c 'docker ps --format \"{{.Names}}\" | grep -i travstats | grep -vi db | head -1'" | tr -d '\r')}"
if [ -z "$APP_RC_CONTAINER" ]; then
  echo "ERROR: could not find the RC-Server app container. Set APP_RC_CONTAINER=<name> and retry." >&2
  exit 1
fi
echo "    app container: $APP_RC_CONTAINER"

echo
echo "This OVERWRITES the RC-Server DB ($DB_RC_CONTAINER on CT$CT_RC)"
echo "with a copy of Prod ($DB_PROD_CONTAINER on CT$CT_PROD). Prod is only read."
if [ "${FORCE:-0}" != "1" ]; then
  read -r -p "Continue? [y/N] " ans
  [ "$ans" = "y" ] || { echo "Aborted."; exit 1; }
fi

echo "==> [1/6] Dump Prod DB inside CT$CT_PROD (custom format)"
ssh_prod "pct exec $CT_PROD -- sh -c 'docker exec $DB_PROD_CONTAINER pg_dump -U $DB_USER -Fc $DB_NAME > $DUMP'"

echo "==> [2/6] Move dump CT$CT_PROD -> pve node(s) -> CT$CT_RC"
ssh_prod "pct pull $CT_PROD $DUMP $DUMP"
if [ "$PROD_NODE" != "$PVE_NODE" ]; then
  ssh_prod "cat $DUMP" | ssh_node "cat > $DUMP"
  ssh_prod "rm -f $DUMP"
fi
ssh_node "pct push $CT_RC $DUMP $DUMP"

# --- Keep the RC's OWN credentials across the clone --------------------------
# Forgejo #32. The clone carries the database and NOT `/app/data/secrets/`, so
# prod's `admin_settings` arrives holding prod's CIPHERTEXT while the RC holds a
# different encryption key. Every affected provider then reads as unconfigured,
# and it fails quietly: a failed decrypt is a warn, and the resolver treats an
# undecryptable value as absent on purpose, so the only outward sign is a
# provider that does nothing — indistinguishable from one nobody switched on.
#
# The remedy is NOT to bring prod's keys along. That would put production key
# material on a test box to solve a bookkeeping problem. It is to keep the RC's
# own keys, which were entered on the RC, encrypted with the RC's key, and work.
# Same shape as the public_url block below: a value that belongs to the RC is
# taken out of the way and put back after prod's row has landed on top of it.
#
# Column-agnostic on purpose. The credential columns differ between release
# lines, so they are discovered from the row itself rather than listed here —
# a list would go stale silently and lose exactly the key nobody noticed.
KEY_SQL="/tmp/travstats-rc-keys.sql"
GEN_SQL="/tmp/travstats-rc-keygen.sql"
if [ -z "${KEEP_INHERITED_KEYS:-}" ]; then
  echo "==> [2b/6] Save the RC's own API keys before prod's row lands on them"
  # Sent as base64 over stdin, not quoted through ssh -> pct exec -> docker exec
  # -> psql. Four shell layers each eat a backslash, and this statement is made
  # of dollar-quoting and a regex; the repo's own guidance says to pipe rather
  # than escape, and this is exactly the case it was written for.
  #
  # One guarded statement per column, like the public_url block below: prod's
  # schema may predate a column the RC has, and a single wide UPDATE would fail
  # as a whole rather than skip the one column that is missing.
  #
  # `-o` keeps the output ON the RC. The values are ciphertext, but they are
  # still the RC's credentials and there is no reason for them to travel to
  # whichever machine happens to be running this script.
  base64 -w0 <<'GENSQL' | ssh_node "pct exec $CT_RC -- sh -c 'base64 -d > $GEN_SQL'"
SELECT coalesce(string_agg(
  format('DO $do$ BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name=''admin_settings'' AND column_name=%L) THEN UPDATE admin_settings SET %I=%L; END IF; END $do$;',
         key, key, value), E'\n'), '')
FROM admin_settings a, LATERAL jsonb_each_text(to_jsonb(a))
WHERE value IS NOT NULL AND key <> 'push_instance_secret'
  AND (key ~ '(api_key|client_id|client_secret|_token|_secret|opensky_password)$'
     -- Server identity (federation_*): the RC keeps its own key, origin and switch.
     -- Prod's key and origin would make the RC sign as prod, or sit switched off with
     -- a key it cannot decrypt. The `_private_key` suffix is not matched above.
     OR key IN ('federation_enabled', 'federation_origin', 'federation_private_key', 'trip_federation_enabled'));
GENSQL
  ssh_node "pct exec $CT_RC -- docker cp $GEN_SQL $DB_RC_CONTAINER:$GEN_SQL"
  # Fail before touching the RC database if saving its credentials failed.
  ssh_node "pct exec $CT_RC -- docker exec $DB_RC_CONTAINER sh -c 'umask 077; psql -X -v ON_ERROR_STOP=1 -U $DB_USER -d $DB_NAME -At -o $KEY_SQL -f $GEN_SQL && chmod 600 $KEY_SQL'"
  ssh_node "pct exec $CT_RC -- docker cp $DB_RC_CONTAINER:$KEY_SQL $KEY_SQL"
  SAVED=$(ssh_node "pct exec $CT_RC -- awk '/^DO/{n++} END{print n+0}' $KEY_SQL" | tr -d '\r\n ')
  [[ "$SAVED" =~ ^[0-9]+$ ]] || { echo "Cannot verify saved credential count" >&2; exit 1; }
  echo "    $SAVED RC credential column(s) saved. Unset providers stay unconfigured."
fi

echo "==> [3/6] Stop RC-Server app ($APP_RC_CONTAINER) to release DB connections"
ssh_node "pct exec $CT_RC -- sh -c 'docker stop $APP_RC_CONTAINER'"

echo "==> [4/6] Recreate RC-Server DB + restore (PostGIS-safe: restore into an EMPTY DB)"
# --clean/--if-exists into an existing PostGIS DB fights the extension-managed
# objects (spatial_ref_sys etc.). Dropping and recreating the DB and restoring
# into it empty lets the dump recreate the extension + data cleanly.
ssh_node "pct exec $CT_RC -- docker cp $DUMP $DB_RC_CONTAINER:$DUMP"
ssh_node "pct exec $CT_RC -- docker exec $DB_RC_CONTAINER psql -U $DB_USER -d postgres -c \"SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname='$DB_NAME' AND pid<>pg_backend_pid();\""
ssh_node "pct exec $CT_RC -- docker exec $DB_RC_CONTAINER psql -U $DB_USER -d postgres -c \"DROP DATABASE IF EXISTS $DB_NAME;\""
ssh_node "pct exec $CT_RC -- docker exec $DB_RC_CONTAINER psql -U $DB_USER -d postgres -c \"CREATE DATABASE $DB_NAME OWNER $DB_USER;\""
ssh_node "pct exec $CT_RC -- docker exec $DB_RC_CONTAINER pg_restore -U $DB_USER -d $DB_NAME --no-owner $DUMP"

# Clear copied mailbox access before any worker can start. Quoted heredocs
# keep PostgreSQL's dollar quoting intact across the SSH hop.
echo "==> Disable inherited mail, calendar, plugin and WebDAV jobs on the RC"
ssh_node "pct exec $CT_RC -- docker exec -i $DB_RC_CONTAINER psql -X -v ON_ERROR_STOP=1 -U $DB_USER -d $DB_NAME" <<'MAIL_SQL'
DO $mail$
DECLARE
  target record;
BEGIN
  -- Outbound jobs must stay off even if the source credentials can be read.
  -- Older snapshots may lack some of the tables or their individual switches.
  FOR target IN
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema='public' AND (
      (table_name IN ('smtp_config','calendar_sources','suggestion_plugins','user_webdav_syncs')
        AND column_name='enabled')
      OR (table_name='suggestion_plugins' AND column_name='list_enabled')
      OR (table_name='admin_settings' AND column_name IN ('push_enabled','webdav_sync_enabled'))
    )
  LOOP
    EXECUTE format('UPDATE public.%I SET %I=false', target.table_name, target.column_name);
  END LOOP;
  IF to_regclass('public.mail_intake_sources') IS NOT NULL THEN
    UPDATE public.mail_intake_sources SET enabled=false, password_encrypted=NULL;
  END IF;
END $mail$;
MAIL_SQL

if [ -z "${KEEP_INHERITED_KEYS:-}" ]; then
  # The dump also carries per-user credentials. Never leave them behind when
  # the RC had no corresponding value. The RC retains its own provider keys.
  echo "==> Isolate copied provider credentials and delivery settings"
  ssh_node "pct exec $CT_RC -- docker exec -i $DB_RC_CONTAINER psql -X -v ON_ERROR_STOP=1 -U $DB_USER -d $DB_NAME" <<'SCOPE_SQL'
DO $scope$
DECLARE
  target record;
BEGIN
  FOR target IN
    SELECT table_name, string_agg(format('%I = NULL', column_name), ', ') AS assignments
    FROM information_schema.columns
    WHERE table_schema='public' AND table_name IN ('admin_settings','user_settings')
      AND is_nullable='YES' AND column_name ~ '(api_key|client_id|client_secret|_token|_secret|webdav_password_encrypted|push_instance_id|push_consent_at|opensky_password)$'
    GROUP BY table_name
  LOOP
    EXECUTE format('UPDATE public.%I SET %s', target.table_name, target.assignments);
  END LOOP;
END $scope$;
SCOPE_SQL
fi

# Re-apply the RC's own identity, which the prod clone just overwrote. The dump
# carries prod's admin_settings, so all three URL fields now describe PROD — and
# every one of them is an address the RC then hands to somebody:
#
#   public_url    the pairing QR the mobile app scans      (routes/pairing.ts)
#   frontend_url  invitation and password-reset links      (admin/invitations.ts,
#                                                           passwordReset.ts)
#   lan_url       the local address shown in the admin UI
#
# Only public_url was re-set here until 2026-09-08, and the other two were the
# bug (forgejo#115) read backwards: prod had been rebuilt from an RC dump and
# carried the RC's identity, so prod's own pairing QR sent the phone to the RC,
# where the code is unknown — 400, and the app says "expired or wrong". The same
# clone in this direction leaves the RC pointing at prod. One field re-set out of
# three is not a fix, it is the same defect with a different sign.
#
# Guarded with an IF EXISTS per column: older release lines (e.g. 2.2.x) predate
# these columns, and a bare UPDATE would error out and abort the staging run
# mid-way. One statement per column, so a schema missing ONE of them still gets
# the others — a single wide UPDATE would lose all three to the oldest column.
#
# RC_PUBLIC_URL is the RC's own address, however it is reached. Since 2026-09-08
# that is NOT the public instance name — that name serves prod now.
RC_FRONTEND_URL="${RC_FRONTEND_URL:-${RC_PUBLIC_URL:-}}"

set_rc_url() {  # $1 = column, $2 = value
  local col="$1" val="$2"
  [ -n "$val" ] || return 0
  echo "==> Re-set RC $col (if the column exists)"
  local encoded
  encoded=$(printf '%s' "$val" | base64 -w0)
  ssh_node "pct exec $CT_RC -- docker exec -i $DB_RC_CONTAINER psql -X -v ON_ERROR_STOP=1 -U $DB_USER -d $DB_NAME -v col=$col -v encoded=$encoded" <<'URL_SQL'
SELECT format('UPDATE public.admin_settings SET %I=%L', :'col', convert_from(decode(:'encoded', 'base64'), 'UTF8'))
WHERE EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='admin_settings' AND column_name=:'col')
\gexec
URL_SQL
}

# Server identity (federation_*) describes the machine, like the URLs above. Clear what prod's
# row just brought in; step 5b re-applies the RC's own values. Without this an RC that never had
# an identity would come up signing as prod. KEEP_INHERITED_KEYS opts out, as for the API keys.
if [ -z "${KEEP_INHERITED_KEYS:-}" ]; then
  echo "==> Clear prod's federation identity on the RC (if the columns exist)"
  ssh_node "pct exec $CT_RC -- docker exec -i $DB_RC_CONTAINER psql -X -v ON_ERROR_STOP=1 -U $DB_USER -d $DB_NAME" <<'FED_SQL'
DO $fed$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='admin_settings' AND column_name='trip_federation_enabled') THEN
    UPDATE public.admin_settings SET trip_federation_enabled=false;
  END IF;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='admin_settings' AND column_name='federation_private_key') THEN
    UPDATE public.admin_settings SET federation_enabled=false, federation_origin=NULL, federation_private_key=NULL;
  END IF;
END $fed$;
FED_SQL
fi

set_rc_url public_url   "${RC_PUBLIC_URL:-}"
set_rc_url frontend_url "$RC_FRONTEND_URL"
set_rc_url lan_url      "${RC_LAN_URL:-}"

if [ -z "${RC_PUBLIC_URL:-}" ]; then
  echo "    NOTE: RC_PUBLIC_URL unset — the RC keeps PROD's identity from the dump."
  echo "          Its pairing QR and its invitation mails then point at prod."
fi

restore_rc_keys() {
  ssh_node "pct exec $CT_RC -- docker cp $KEY_SQL $DB_RC_CONTAINER:$KEY_SQL"
  # Do not let a SQL error print a statement containing a saved credential.
  ssh_node "pct exec $CT_RC -- docker exec $DB_RC_CONTAINER psql -X -q -1 -v ON_ERROR_STOP=1 -U $DB_USER -d $DB_NAME -f $KEY_SQL >/dev/null 2>&1" ||
    { echo "RC credential restore failed" >&2; exit 1; }
}

if [ "${SAVED:-0}" != "0" ]; then
  restore_rc_keys
fi

echo "==> [5/6] Restart RC-Server app (entrypoint runs prisma migrate deploy)"
ssh_node "pct exec $CT_RC -- sh -c 'docker start $APP_RC_CONTAINER'"

# Repeat after migrations for fields missing from the older dump. The restore
# leaves prod's schema in place and the entrypoint migrates it up; a column the
# RC has and prod did not only exists once that has run. Applying earlier would
# skip exactly the newest credential, which is the one a candidate is most
# likely to be testing.
if [ -z "${KEEP_INHERITED_KEYS:-}" ] && [ "${SAVED:-0}" != "0" ]; then
  echo "==> [5b/6] Wait for the entrypoint migration, then re-apply the RC's own keys"
  ready=false
  for _ in $(seq 1 90); do
    if ssh_node "pct exec $CT_RC -- docker inspect --format '{{.State.Health.Status}}' $APP_RC_CONTAINER" | grep -qx healthy; then
      ready=true
      break
    fi
    sleep 2
  done
  if [ "$ready" != true ]; then
    echo "RC did not become healthy. Saved keys remain on the RC for recovery." >&2
    exit 1
  fi
  restore_rc_keys
  echo "    Re-applied. Decrypt warnings after this run mean a key that was ALREADY broken"
  echo "    on the RC before the clone, not one this script lost."
fi

echo "==> [6/6] Cleanup dump files"
ssh_prod "pct exec $CT_PROD -- sh -c 'rm -f $DUMP'; rm -f $DUMP" || true
ssh_node "pct exec $CT_RC -- sh -c 'docker exec $DB_RC_CONTAINER rm -f $DUMP $KEY_SQL $GEN_SQL; rm -f $DUMP $KEY_SQL $GEN_SQL' ; rm -f $DUMP" || true

echo
echo "Done. The RC Server now holds a copy of Prod data (migrated up by the app entrypoint)."
# Derived, not hardcoded: this line used to print the beta server's address, so it sent you
# to the BETA server to verify a restore that had happened on the RC Server.
if [ -n "${RC_PUBLIC_URL:-}" ]; then
  echo "Next: verify ${RC_PUBLIC_URL%/}/health on CT$CT_RC, then run UAT."
else
  echo "Next: verify /health on CT$CT_RC (address in CLAUDE.local.md), then run UAT."
fi
