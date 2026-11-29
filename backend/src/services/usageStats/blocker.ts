import { buildVersion } from "../../utils/version";

/** Opt-out for any host that must never report (workers, CI, demo instances). */
export const DISABLE_ENV = "TRAVSTATS_DISABLE_USAGE_STATS";

const REAL_VERSION = /^\d+\.\d+\.\d+(-(rc|security-rc|beta|alpha)\.\d+)?$/;
/** Database names of scratch databases: worker `<slug>_test`, `*_dev`, `flights_dev`. */
const SCRATCH_DB = /(^|[_-])(test|dev|e2e|ci)($|[_-])/i;

function databaseName(url: string | undefined): string {
  if (!url) return "";
  try {
    return decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
  } catch {
    return "";
  }
}

/**
 * Why this process must never send usage statistics, or null when it may.
 * A fresh test database mints a fresh install id on every run; before this guard
 * each jest run that granted consent became a new "install" on the stats server.
 */
export function usageStatsBlockedReason(
  env: NodeJS.ProcessEnv = process.env,
  version: string = buildVersion
): string | null {
  const flag = env[DISABLE_ENV];
  if (flag && flag !== "0" && flag.toLowerCase() !== "false") return DISABLE_ENV;
  if (env.NODE_ENV === "test" || env.JEST_WORKER_ID) return "test environment";
  if (env.NODE_ENV === "development") return "development environment";
  if (!REAL_VERSION.test(version) || version === "0.0.0-dev") return "no release version";
  if (SCRATCH_DB.test(databaseName(env.DATABASE_URL))) return "scratch database";
  return null;
}
