#!/usr/bin/env bash
# Run only against an empty, disposable database:
# bash scripts/stage-rc-from-prod.test.sh docker exec -i <test-container> psql -U postgres -d stage_test
set -euo pipefail
script="$(dirname "$0")/stage-rc-from-prod.sh"
bash -n "$script"
(( $# > 0 )) || { echo "Pass a psql command for an empty test database" >&2; exit 2; }
block() {
  awk -v end="$1" '$0 == end {exit} active {print} index($0, "<<" q end q) {active=1}' q="'" "$script"
}
{
  cat <<'SQL'
BEGIN;
DO $guard$
BEGIN
 IF current_database() NOT LIKE '%\_test' OR EXISTS (
   SELECT 1 FROM information_schema.tables WHERE table_schema='public'
 ) THEN RAISE EXCEPTION 'expected an empty test database'; END IF;
END $guard$;
CREATE TABLE admin_settings (
  global_test_api_key text, global_other_api_key text, push_instance_secret text,
  push_enabled boolean, webdav_sync_enabled boolean, webdav_password_encrypted text,
  public_url text, federation_enabled boolean, federation_origin text, federation_private_key text
);
CREATE TABLE user_settings (name text, photoprism_token text, opensky_client_id text);
INSERT INTO admin_settings VALUES ('rc-only',NULL,'not-portable',false,false,NULL,NULL,false,NULL,NULL);
SQL
  # Save the generated statements in a psql variable, never a local file.
  block GENSQL | sed 's/^FROM admin_settings/AS saved FROM admin_settings/; $s/;$//'
  echo '\gset'
  block MAIL_SQL
  cat <<'SQL'
CREATE TABLE calendar_sources (enabled boolean);
CREATE TABLE suggestion_plugins (enabled boolean, list_enabled boolean);
CREATE TABLE user_webdav_syncs (enabled boolean);
CREATE TABLE smtp_config (enabled boolean);
INSERT INTO calendar_sources VALUES (true);
INSERT INTO suggestion_plugins VALUES (true,true);
INSERT INTO user_webdav_syncs VALUES (true);
INSERT INTO smtp_config VALUES (true);
ALTER TABLE admin_settings ADD COLUMN trip_federation_enabled boolean DEFAULT true;
CREATE TABLE mail_intake_sources (enabled boolean, password_encrypted text);
INSERT INTO mail_intake_sources VALUES (true, 'copied');
INSERT INTO user_settings VALUES ('keep','copied','copied');
UPDATE admin_settings SET global_test_api_key='copied',global_other_api_key='copied',
 push_instance_secret='copied',push_enabled=true,webdav_sync_enabled=true,
 webdav_password_encrypted='copied',federation_enabled=true,federation_private_key='copied';
SQL
  block MAIL_SQL
  block SCOPE_SQL
  block FED_SQL
  block URL_SQL
  cat <<'SQL'
SELECT :'saved' \gexec
DO $test$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM admin_settings WHERE global_test_api_key='rc-only'
   AND global_other_api_key IS NULL AND NOT push_enabled AND push_instance_secret IS NULL
   AND NOT webdav_sync_enabled AND webdav_password_encrypted IS NULL
   AND NOT trip_federation_enabled AND NOT federation_enabled AND federation_private_key IS NULL AND public_url='https://rc.example')
   OR NOT EXISTS (SELECT 1 FROM user_settings WHERE name='keep' AND photoprism_token IS NULL AND opensky_client_id IS NULL)
   OR EXISTS (SELECT 1 FROM calendar_sources WHERE enabled)
   OR EXISTS (SELECT 1 FROM smtp_config WHERE enabled)
   OR EXISTS (SELECT 1 FROM user_webdav_syncs WHERE enabled)
   OR EXISTS (SELECT 1 FROM suggestion_plugins WHERE enabled OR list_enabled)
   OR NOT EXISTS (SELECT 1 FROM mail_intake_sources WHERE NOT enabled AND password_encrypted IS NULL)
 THEN RAISE EXCEPTION 'RC isolation failed'; END IF;
END $test$;
ROLLBACK;
SQL
} | "$@" -X -v ON_ERROR_STOP=1 -v col=public_url -v encoded="$(printf 'https://rc.example' | base64)" -q
