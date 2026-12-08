import logger from "../../utils/logger";
import { usageStatsBlockedReason } from "./blocker";
import { getConsent, getStatsBaseUrl } from "./consent";

const TIMEOUT_MS = 5_000;

/**
 * Pass one Companion's anonymous app ping on to the stats receiver
 * (`POST <base>/v1/app-ping`). It rides the instance's `usageStats` catalogue entry: nothing
 * leaves unless the admin granted usage-statistics consent, the host may report at all and
 * the endpoint is not blanked (the self-hoster kill switch). Never stored, never logged, and
 * never throws — telemetry must not affect the app. Resolves true only when it was sent
 * and accepted.
 */
export async function forwardAppPing(payload: unknown): Promise<boolean> {
  try {
    if (usageStatsBlockedReason()) return false;
    if ((await getConsent()) !== "granted") return false;
    const baseUrl = getStatsBaseUrl();
    if (!baseUrl) return false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await fetch(`${baseUrl}/v1/app-ping`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      return response.ok;
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    // The payload is deliberately not part of the log line.
    logger.debug({ error }, "app ping forward failed");
    return false;
  }
}
