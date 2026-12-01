import logger from "../../utils/logger";
import { instanceTuning } from "../instanceTuning";
import { egressBlock } from "../externalServices/egress";

export const DEFAULT_OVERPASS_URL = "https://overpass-api.de/api/interpreter";
const DEFAULT_FALLBACK = "https://overpass.kumi.systems/api/interpreter";
const COOLDOWN_MS = 5 * 60_000;
const cooldowns = new Map<string, number>();

export function clearOverpassCooldowns(): void {
  cooldowns.clear();
}

export function overpassEndpoint(): string {
  return instanceTuning().marketOverpassUrl ?? DEFAULT_OVERPASS_URL;
}

/** Retry only transport errors and overload responses; parsing errors stay with the caller. */
export async function fetchOverpass<T>(
  primary: string,
  request: (endpoint: string, signal: AbortSignal) => Promise<Response>,
  timeoutMs: number,
  consume: (response: Response) => Promise<T>
): Promise<T> {
  if (await egressBlock("openData")) throw new Error("Overpass internet access is disabled");
  const fallbackUrls = instanceTuning().overpassFallbackUrls ?? DEFAULT_FALLBACK;
  const endpoints = [
    ...new Set([
      primary,
      ...fallbackUrls
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ]),
  ];
  let lastError: unknown = new Error("All Overpass endpoints are cooling down");
  let previous: string | undefined;
  for (const endpoint of endpoints) {
    if (endpoint !== primary && (await egressBlock("overpassFallback"))) break;
    // Reject invalid configuration before the transport catch (it is not an outage).
    const url = new URL(endpoint);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
      throw new Error("Invalid Overpass endpoint");
    const until = cooldowns.get(endpoint);
    if (until && until > Date.now()) {
      previous = endpoint;
      continue;
    }
    cooldowns.delete(endpoint);
    if (previous) logger.warn({ operation: "overpass_failover", from: previous, endpoint });
    let response: Response;
    try {
      response = await request(endpoint, AbortSignal.timeout(timeoutMs));
    } catch (error) {
      lastError = error;
      cooldowns.set(endpoint, Date.now() + COOLDOWN_MS);
      logger.warn({ operation: "overpass_transport_failure", endpoint, error });
      previous = endpoint;
      continue;
    }
    logger.info({ operation: "overpass_answer", endpoint, status: response.status });
    if (!response.ok && response.status !== 429 && response.status < 500) return consume(response);
    if (response.status !== 429 && !(response.status >= 500 && response.status <= 599))
      try {
        return await consume(response);
      } catch (error) {
        // JSON/schema errors are not transport failures. A truncated socket or
        // an abort while reading the body is, and uses the same attempt timer.
        if (
          !error ||
          typeof error !== "object" ||
          !("name" in error) ||
          !["TypeError", "AbortError", "TimeoutError"].includes(String(error.name))
        )
          throw error;
        lastError = error;
        cooldowns.set(endpoint, Date.now() + COOLDOWN_MS);
        logger.warn({ operation: "overpass_transport_failure", endpoint, error });
        previous = endpoint;
        continue;
      }
    cooldowns.set(endpoint, Date.now() + COOLDOWN_MS);
    // Preserve the last HTTP failure for callers' rate-limit/backoff reporting.
    if (endpoint === endpoints[endpoints.length - 1] || (await egressBlock("overpassFallback")))
      return consume(response);
    await response.body?.cancel();
    lastError = new Error(`Overpass HTTP ${response.status}`);
    previous = endpoint;
  }
  throw lastError;
}
