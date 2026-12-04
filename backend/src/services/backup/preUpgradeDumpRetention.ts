import * as fs from "fs";
import * as path from "path";
import logger from "../../utils/logger";

/** How many release-candidate / beta dumps are kept when the admin has not chosen. */
export const DEFAULT_PRE_UPGRADE_DUMP_KEEP = 2;

/** `pre-v<safeVersion>-upgrade-<ISO timestamp with - for : and .>.sql`, as written by upgradeBackup.ts. */
const DUMP_NAME = /^pre-v(.+)-upgrade-(\d{4}-\d{2}-\d{2}T[\d-]+)\.sql$/;

/** Only these are ever pruned; a dump of a final X.Y.Z is a release baseline and stays. */
const PRUNABLE_VERSION = /-(rc|beta)\./;

export interface PreUpgradeDump {
  file: string;
  version: string;
  timestamp: string;
}

export interface PruneResult {
  removed: number;
  freedBytes: number;
}

export function parsePreUpgradeDump(file: string): PreUpgradeDump | null {
  const m = DUMP_NAME.exec(file);
  return m ? { file, version: m[1], timestamp: m[2] } : null;
}

/** The version as it appears in a dump's file name (see upgradeBackup.ts). */
function safeVersion(version: string): string {
  return version.replace(/[^a-zA-Z0-9.-]/g, "_");
}

/**
 * Removes the older pre-upgrade dumps of release candidates and betas.
 *
 * Kept: the newest `keep` rc/beta dumps, EVERY dump of a final version, and
 * the OLDEST dump written for the running version (the clean snapshot a
 * rollback of this very upgrade needs) even when it falls outside the newest `keep`. `keep` of
 * 0 (or less, or not a number) keeps everything. Files that do not match the
 * dump naming are never touched. Only names and sizes are read; a file that
 * cannot be removed is logged and left, and never stops the rest.
 */
export function prunePreUpgradeDumps(options: {
  dir: string;
  keep: number;
  runningVersion: string;
}): PruneResult {
  const { dir, keep, runningVersion } = options;
  const none: PruneResult = { removed: 0, freedBytes: 0 };
  if (!Number.isFinite(keep) || keep <= 0) return none;

  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return none;
    throw error;
  }

  const prunable = names
    .map(parsePreUpgradeDump)
    .filter((d): d is PreUpgradeDump => d !== null && PRUNABLE_VERSION.test(d.version))
    // Newest first; the timestamp is ISO-shaped so a string compare orders it.
    .sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0));

  const running = safeVersion(runningVersion);
  // The OLDEST dump of the running version is the clean pre-migration snapshot;
  // boot retries after a failed migration write later dumps of a half-migrated
  // database, so protecting the newest would let retention eat the good one.
  const originalOfRunning = [...prunable].reverse().find((d) => d.version === running);
  const doomed = prunable.slice(Math.floor(keep)).filter((d) => d !== originalOfRunning);

  const result: PruneResult = { removed: 0, freedBytes: 0 };
  for (const d of doomed) {
    const full = path.join(dir, d.file);
    try {
      const size = fs.statSync(full).size;
      fs.unlinkSync(full);
      result.removed += 1;
      result.freedBytes += size;
    } catch (error) {
      logger.warn({
        operation: "pre_upgrade_dump_prune_failed",
        message: "A pre-upgrade dump could not be removed; it is left in place",
        file: d.file,
        err: error,
      });
    }
  }
  return result;
}

/**
 * The admin's setting. Falls back to the default when the column is not there
 * yet: the boot-time dump runs BEFORE `prisma migrate deploy`, so on the first
 * boot of the build that adds the column it cannot be read.
 */
export async function readPreUpgradeDumpKeep(client: {
  $queryRawUnsafe: <T>(q: string) => Promise<T>;
}): Promise<number> {
  try {
    const rows = await client.$queryRawUnsafe<Array<{ keep: number | null }>>(
      `SELECT pre_upgrade_dump_keep AS keep FROM admin_settings ORDER BY id ASC LIMIT 1`
    );
    const keep = rows[0]?.keep;
    return typeof keep === "number" ? keep : DEFAULT_PRE_UPGRADE_DUMP_KEEP;
  } catch (error) {
    // Only "the column does not exist yet" means the default. Any other failure
    // (connection, timeout) must not turn into destructive pruning for an admin
    // who may have chosen 0 = keep all: skip this run instead.
    const text = `${(error as { code?: string })?.code ?? ""} ${(error as Error)?.message ?? ""}`;
    if (/42703|pre_upgrade_dump_keep/.test(text)) return DEFAULT_PRE_UPGRADE_DUMP_KEEP;
    logger.warn({
      operation: "pre_upgrade_dump_keep_unreadable",
      message: "The pre-upgrade dump retention setting could not be read; pruning is skipped",
      err: error,
    });
    return 0;
  }
}

/** Prune and log; counts and bytes only, never file contents. Never throws. */
export function runPreUpgradeDumpRetention(options: {
  dir: string;
  keep: number;
  runningVersion: string;
}): PruneResult {
  try {
    const result = prunePreUpgradeDumps(options);
    logger.info({
      operation: "pre_upgrade_dump_retention",
      message: "Pre-upgrade dump retention ran",
      keep: options.keep,
      removed: result.removed,
      freedBytes: result.freedBytes,
    });
    return result;
  } catch (error) {
    logger.warn({
      operation: "pre_upgrade_dump_retention_failed",
      message: "Pre-upgrade dump retention failed; dumps are left in place",
      err: error,
    });
    return { removed: 0, freedBytes: 0 };
  }
}

/** Nightly step: reads the setting from the database. */
export async function enforcePreUpgradeDumpRetention(
  client: Parameters<typeof readPreUpgradeDumpKeep>[0],
  dir: string,
  runningVersion: string
): Promise<PruneResult> {
  const keep = await readPreUpgradeDumpKeep(client);
  return runPreUpgradeDumpRetention({ dir, keep, runningVersion });
}
