/**
 * Schema-drift regression check.
 *
 * Runs `prisma migrate diff --from-migrations --to-schema --exit-code`,
 * replaying the migration folder into a scratch shadow database. If the live DB state (after `prisma
 * migrate deploy`) and `schema.prisma` disagree, exits with code 2 — the
 * same convention used by `--exit-code`.
 *
 * Why this exists: in 2026-04 the prod DB was found to have drifted from
 * `schema.prisma` (NOT NULL flips on `flights.has_live_tracking`,
 * `user_settings.historical_enrichment_*` etc.). Migration `20260419140000_schema_drift_fix`
 * resolved it, and this check exists so the same gap cannot reopen silently.
 *
 * It is NOT wired into CI, despite what this comment claimed until
 * 2026-09-01. `.github/workflows/ci.yml` runs one job — Prettier on changed
 * frontend files — and `grep check-schema-drift .github/` finds nothing. Two
 * plan documents under `docs/superpowers/` repeat the same false claim.
 * Wiring it in is forgejo#60; correcting the claim was free and is done here,
 * because a check that lies about being automated is worse than one that
 * admits it is manual.
 *
 * Why `--from-migrations` and not `--from-schema-datasource` (changed
 * 2026-09-01, forgejo#74):
 *
 * This comment used to argue the opposite, because with the
 * `postgresqlExtensions` preview feature enabled `--from-migrations` failed to
 * register raw `CREATE EXTENSION` statements in the shadow database and
 * reported postgis as drift on every run. **That feature is no longer in
 * `schema.prisma`** — measured 2026-09-01, `postgresqlExtensions` and `postgis`
 * appear nowhere in it — so the objection has expired. If either ever returns,
 * this is the paragraph that explains the false positive you will then see.
 *
 * What replaced it is a worse failure the datasource comparison always had:
 * it compares against whatever database happens to be connected, and this
 * project's dev database is shared by every worktree. Measured on the same
 * day, a dev DB still holding another branch's migrations reported 22
 * statements of "drift" that were nothing but a branch switch. Replaying the
 * migration folder into a scratch database instead makes the answer depend
 * only on the two things being compared, so it is the same on any branch, at
 * any time, with any database attached.
 *
 * Usage (local):
 *   1. cd backend && DATABASE_URL=... npx prisma migrate deploy  # bring DB up
 *   2. DATABASE_URL=... npm run check:drift
 *
 * Usage (CI): see `.github/workflows/ci.yml` — "Check schema drift" runs
 * after the migrate-deploy step against the same DATABASE_URL.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { createPrismaClient } from "../src/prismaClient";

const SCHEMA_PATH = resolve(__dirname, "..", "prisma", "schema.prisma");
const MIGRATIONS_PATH = join(__dirname, "..", "prisma", "migrations");

function fail(message: string, hint?: string): never {
  process.stderr.write(`\n[check:drift] ${message}\n`);
  if (hint) {
    process.stderr.write(`[check:drift] Hint: ${hint}\n`);
  }
  process.exit(1);
}

const DERIVED_SHADOW_NAME = "travstats_drift_shadow";

/**
 * `prisma migrate diff --shadow-database-url` does NOT create the database it
 * is pointed at — it answers P1003. So the derived shadow is created here when
 * it is missing. Without this the check could never pass on a fresh server:
 * the CI job was red on every run from the day it was wired (2026-09-15,
 * forgejo#60) until 2026-09-16, and a developer running it the documented way
 * met the same P1003. An explicit SHADOW_DATABASE_URL is left alone — whoever
 * sets it owns that database.
 */
async function ensureDerivedShadowDatabase(databaseUrl: string): Promise<void> {
  const client = createPrismaClient({ url: databaseUrl });
  try {
    const rows = await client.$queryRaw<Array<{ one: number }>>`
      SELECT 1 AS one FROM pg_database WHERE datname = ${DERIVED_SHADOW_NAME}`;
    if (rows.length === 0) {
      process.stdout.write(`[check:drift] Creating shadow database ${DERIVED_SHADOW_NAME}...\n`);
      // A database name cannot be a bound parameter; the name is a constant.
      await client.$executeRawUnsafe(`CREATE DATABASE "${DERIVED_SHADOW_NAME}"`);
    }
  } catch (error) {
    fail(
      `Could not prepare the shadow database: ${error instanceof Error ? error.message : String(error)}`,
      "The DATABASE_URL role needs CREATEDB, or set SHADOW_DATABASE_URL to an existing empty database."
    );
  } finally {
    await client.$disconnect();
  }
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    fail(
      "DATABASE_URL is not set.",
      "Point it at a fully migrated Postgres database. Locally:\n" +
        "  cd backend && DATABASE_URL=postgresql://flights_dev:${DEV_DB_PASSWORD}@localhost:5433/flights_dev \\\n" +
        "    npx prisma migrate deploy\n" +
        "  DATABASE_URL=postgresql://flights_dev:${DEV_DB_PASSWORD}@localhost:5433/flights_dev \\\n" +
        "    npm run check:drift"
    );
  }

  if (!existsSync(SCHEMA_PATH)) {
    fail(`schema.prisma not found at ${SCHEMA_PATH}`);
  }

  // The scratch database the migration folder is replayed into. Derived so a
  // developer never has to set a second variable, overridable because a shared
  // CI role may not be allowed to CREATE DATABASE. It is never written to by
  // anything else and holds no data worth keeping.
  // Keep query parameters such as connection_limit separate from the DB name.
  // Never run Prisma's destructive shadow replay against the original database.
  const source = new URL(databaseUrl);
  const shadow = new URL(process.env.SHADOW_DATABASE_URL || databaseUrl);
  if (!process.env.SHADOW_DATABASE_URL) shadow.pathname = "/" + DERIVED_SHADOW_NAME;
  if (
    source.hostname === shadow.hostname &&
    (source.port || "5432") === (shadow.port || "5432") &&
    decodeURIComponent(source.pathname) === decodeURIComponent(shadow.pathname)
  ) {
    fail("The migration shadow must be a separate database.");
  }
  const shadowUrl = shadow.toString();
  if (!process.env.SHADOW_DATABASE_URL) await ensureDerivedShadowDatabase(databaseUrl);

  // Prisma 7 renamed `--to-schema-datamodel` to `--to-schema` and removed
  // `--shadow-database-url` outright: the shadow database is now read from
  // `prisma.config.ts`, which takes it from SHADOW_DATABASE_URL. Hence the
  // variable in the child environment below rather than a flag here.
  const args = [
    "prisma",
    "migrate",
    "diff",
    "--from-migrations",
    MIGRATIONS_PATH,
    "--to-schema",
    SCHEMA_PATH,
    "--exit-code",
  ];

  process.stdout.write("[check:drift] Replaying migrations → comparing with schema.prisma...\n");
  const result = spawnSync("npx", args, {
    stdio: "inherit",
    shell: process.platform === "win32",
    env: { ...process.env, DATABASE_URL: databaseUrl, SHADOW_DATABASE_URL: shadowUrl },
  });

  if (result.error) {
    fail(`Failed to spawn prisma: ${result.error.message}`);
  }

  const code = result.status ?? 1;
  if (code === 0) {
    process.stdout.write(
      "[check:drift] OK — the migration history produces exactly schema.prisma.\n"
    );
    process.exit(0);
  }
  if (code === 2) {
    process.stderr.write(
      "\n[check:drift] DRIFT DETECTED — DB state does not match schema.prisma.\n" +
        "[check:drift] Either generate a migration that brings the DB to schema state\n" +
        "[check:drift] (`npx prisma migrate dev --name <slug>` or hand-write one with\n" +
        "[check:drift] backfills / IF EXISTS guards), or revert the schema change.\n"
    );
    process.exit(2);
  }
  fail(`prisma migrate diff exited with unexpected code ${code}.`);
}

void main();
