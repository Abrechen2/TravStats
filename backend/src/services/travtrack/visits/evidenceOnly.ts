import { createFromEnrichment } from "./stopFindings";
import { enrichStop, placeOfEnrichment } from "./enrich";
import type { Stop } from "../legs";
import type { RunContext } from "./project";

/**
 * A stop the venue lookup could not answer (the building layer down, or held back by the run's
 * outage): the plugins and the calendar are asked anyway, and a place they name makes the
 * finding now. Overpass answered 502 or timed out on every run of 30.11.2026, and a customer
 * appointment the plugin's archive knew waited for a page open instead. Null: nothing named
 * the stop, which stays owed to the lookup.
 */
export async function fromEvidenceAlone(
  ctx: RunContext,
  stop: Stop,
  finding: Parameters<typeof createFromEnrichment>[4],
  outcome: (what: string) => void,
  /** `plugins`: only a plugin's place may name the stop (a silenced place). */
  from: "any" | "plugins" = "any"
): Promise<{ open: boolean; go: boolean } | null> {
  if (!ctx.plugins && (from === "plugins" || !ctx.calendar)) return null;
  const span = { fromMs: stop.fromMs, untilMs: stop.untilMs, ...stop.anchor };
  const e = await enrichStop(ctx, { ...span, zone: finding.zone }, null, undefined);
  const place = await placeOfEnrichment(
    ctx.userId,
    from === "plugins" ? { ...e, calendar: null } : e
  );
  if (!place) return null;
  outcome(`created:${place.createdFrom}`);
  return createFromEnrichment(ctx, stop, place, e, finding);
}
