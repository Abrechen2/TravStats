import logger from "../../utils/logger";
import { usageStatsBlockedReason } from "./blocker";
import { getConsent, getStatsBaseUrl } from "./consent";

const TIMEOUT_MS = 5_000;

/** Shared gate and timeout for both relays; never throws, the caller's data is not logged. */
async function relay(
  path: (baseUrl: string) => string,
  init: { method: "POST" | "DELETE"; body?: string }
): Promise<boolean> {
  try {
    if (usageStatsBlockedReason()) return false;
    if ((await getConsent()) !== "granted") return false;
    const baseUrl = getStatsBaseUrl();
    if (!baseUrl) return false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await fetch(path(baseUrl), {
        method: init.method,
        ...(init.body !== undefined && {
          headers: { "Content-Type": "application/json" },
          body: init.body,
        }),
        signal: controller.signal,
      });
      return response.ok;
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    // The payload and the install id are deliberately not part of the log line.
    logger.debug({ error }, "app ping relay failed");
    return false;
  }
}

/**
 * Pass one Companion's anonymous app ping on to the stats receiver
 * (`POST <base>/v1/app-ping`). It rides the instance's `usageStats` catalogue entry: nothing
 * leaves unless the admin granted usage-statistics consent, the host may report at all and
 * the endpoint is not blanked (the self-hoster kill switch). Never stored, never logged, and
 * never throws. Resolves true only when it was sent and accepted.
 */
export const forwardAppPing = (payload: unknown): Promise<boolean> =>
  relay((base) => `${base}/v1/app-ping`, { method: "POST", body: JSON.stringify(payload) });

/** Consent withdrawal: ask the receiver to erase this install's row (`DELETE /v1/app-install/{id}`). */
export const forwardAppInstallErasure = (installId: string): Promise<boolean> =>
  relay((base) => `${base}/v1/app-install/${encodeURIComponent(installId)}`, {
    method: "DELETE",
  });
