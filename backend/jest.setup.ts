import { BASE_URL_ENV, WORKER_DB_ENV, workerDatabaseUrl } from "./jest.workerDatabase";

/**
 * Cap the connection pool before anything constructs a Prisma client.
 *
 * Prisma sizes its pool as `cpus * 2 + 1`, which is 65 on a 32-core machine
 * against a Postgres that allows 100. One dev server already connected is
 * enough to exhaust it, and the suite then fails in three figures with timeouts
 * and `40P01` deadlocks that read like broken code rather than a starved pool.
 * That has cost this project several debugging sessions.
 *
 * This runs in `setupFiles` — before the test file, and therefore before
 * `src/db.ts` reads the URL. `globalSetup` would be too late: its environment
 * does not reach the workers.
 */

/** The URL a test run should use. An explicitly chosen limit is left alone. */
export function withConnectionLimit(url: string, limit = 5): string {
  if (/[?&]connection_limit=/.test(url)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}connection_limit=${limit}`;
}

/**
 * In a parallel run each worker uses its own copy of the database, made by
 * `jest.globalSetup.ts` (see `jest.workerDatabase.ts` for why). The base URL is
 * read from its own variable, not from DATABASE_URL: in-band, this file runs
 * once per test file in the same process, and would otherwise suffix twice.
 */
function testDatabaseUrl(): string | undefined {
  const workerId = Number(process.env.JEST_WORKER_ID);
  const base = process.env[BASE_URL_ENV];
  if (process.env[WORKER_DB_ENV] === "1" && base && workerId > 0) {
    return workerDatabaseUrl(base, workerId);
  }
  return process.env.DATABASE_URL;
}

/**
 * Since rc.52 another member's change to a linked trip waits for confirmation by default
 * (services/sharing/pending/mode.ts). The sharing suites written before test the immediate
 * apply; they keep doing so through this instance default. The pending suites delete it.
 */
process.env.SHARE_CHANGES_DEFAULT_MODE ??= "auto";

const url = testDatabaseUrl();
if (url) {
  process.env.DATABASE_URL = withConnectionLimit(url);
}

/**
 * Area recognition runs on every stay scan since 2026-11-01, so a scan test that
 * passes no `marketFetcher` would reach the public Overpass servers (primary and fallback). Refuse that
 * here: the scan then records an unreachable provider, which is what such a test
 * should see anyway, and the suite never depends on a third party.
 */
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (/^https?:\/\/([a-z0-9-]+\.)*(overpass-api\.de|overpass\.kumi\.systems)\//i.test(url)) {
    throw new TypeError("fetch failed: Overpass is not reachable from tests");
  }
  // The same for the two FX providers: a test that forgets to stub the resolver
  // would otherwise ask the real ECB / CDN, and go red or slow whenever they do.
  // A refused fetch is what the FX chain sees as "provider down" (null rate).
  if (
    /^https?:\/\/(api\.frankfurter\.(app|dev)|cdn\.jsdelivr\.net\/npm\/@fawazahmed0)/i.test(url)
  ) {
    throw new TypeError("fetch failed: the FX providers are not reachable from tests");
  }
  return realFetch(input, init);
}) as typeof fetch;
