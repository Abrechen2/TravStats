import { GAP_CHOICES } from "./gap";
import type { ProbeResult } from "./resolve";
import type { Candidate, ChoiceOption, JudgeOpts } from "./types";

/**
 * Per-entry choice (owner, 2026-12-12). An entry the job cannot decide — a border or
 * catalogue-vs-coordinate conflict, a typed wall clock in a spring-forward gap — is offered to the
 * account with the answers it can pick. Each answer is the SAME judgement the domain module makes,
 * forced onto one candidate zone (and, for a gap, one direction), so a picked entry is written
 * exactly as an undisputed one would be. An answer the forced judgement still refuses is not
 * offered. Nothing is ever picked by default: without a pick the entry stays untouched.
 */

export type Judge = (opts: JudgeOpts) => Candidate | null | Promise<Candidate | null>;

/** The probe a forced judgement uses instead of resolving the place. */
export const forcedProbe = (opts: JudgeOpts): ProbeResult | null =>
  opts.zone ? { kind: "zone", zone: opts.zone, source: "chosen" } : null;

async function optionsForZone(judge: Judge, zone: string): Promise<ChoiceOption[]> {
  const plain = await judge({ zone });
  if (plain?.action === "write" && plain.proposal) {
    return [{ key: `zone:${zone}`, zone, gap: null, values: plain.proposal, sample: plain.sample }];
  }
  if (plain?.exception !== "dst_gap") return [];
  const out: ChoiceOption[] = [];
  for (const gap of GAP_CHOICES) {
    const c = await judge({ zone, gap });
    if (c?.action === "write" && c.proposal) {
      out.push({ key: `zone:${zone}|gap:${gap}`, zone, gap, values: c.proposal, sample: c.sample });
    }
  }
  return out;
}

/**
 * The judgement of one row plus, where it is a conflict or a gap, the answers the account may
 * pick. A row with answers becomes an `ask`; one without keeps its verdict (listed, never written).
 */
export async function withOptions(judge: Judge): Promise<Candidate | null> {
  const c = await judge({});
  if (!c) return null;
  const zones =
    c.exception === "border_conflict"
      ? c.candidates
      : c.exception === "dst_gap" && c.zone
        ? [c.zone]
        : [];
  if (zones.length === 0) return c;
  const options: ChoiceOption[] = [];
  for (const zone of zones) options.push(...(await optionsForZone(judge, zone)));
  if (options.length === 0) return c;
  return { ...c, action: "ask", options };
}
