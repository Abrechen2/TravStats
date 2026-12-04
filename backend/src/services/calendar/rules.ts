/**
 * Calendar rules: a matched event's purpose and proposed name (spec
 * 2026-11-23-plugins-and-calendar.md, "Rules → purpose and name"). Ordered,
 * first match wins, none by default — an event without a rule proposes its
 * title and no purpose (unknown stays unknown).
 */
import { prisma } from "../../db";
import type { CalendarRule } from "../../prisma";
import { AppError } from "../../middleware/errorHandler";
import { z } from "../../schemas/zod";
import type { CalendarEvent } from "./icsParse";
import { resolvePurposePair } from "../purpose/accountPurpose";
import { reconcileCustomPurposeKey } from "../purpose/customPurposes";

export const MAX_CALENDAR_RULES = 50;
const NAME_CAP = 200;

export const calendarRuleInputSchema = z
  .object({
    kind: z.enum(["calendar", "keyword"]),
    sourceId: z.string().uuid().nullable().optional(),
    /** calendar: only events of this CalDAV collection (its name or href); absent = the whole source. */
    collection: z.string().trim().min(1).max(500).nullable().optional(),
    token: z.string().trim().min(1).max(80).nullable().optional(),
    matchMode: z.enum(["contains", "startsWith"]).default("contains"),
    purpose: z.enum(["private", "business"]).nullable().optional(),
    /**
     * Additive (2026-12-04): a purpose of the account's catalogue (`builtin:<key>` |
     * `custom:<uuid>`). It decides the kind, so `purpose` may be left out; beside it, `purpose`
     * must name the same kind.
     */
    purposeKey: z.string().trim().min(1).max(80).nullable().optional(),
    nameTemplate: z.string().trim().min(1).max(200).nullable().optional(),
    placeId: z.string().uuid().nullable().optional(),
  })
  .strict()
  .superRefine((r, ctx) => {
    if (r.kind === "calendar" && !r.sourceId)
      ctx.addIssue({ code: "custom", path: ["sourceId"], message: "required" });
    if (r.kind === "keyword" && !r.token)
      ctx.addIssue({ code: "custom", path: ["token"], message: "required" });
  });
export type CalendarRuleInput = z.infer<typeof calendarRuleInputSchema>;

export const calendarRulesPutSchema = z
  .object({ rules: z.array(calendarRuleInputSchema).max(MAX_CALENDAR_RULES) })
  .strict();

export const calendarRuleViewSchema = z.object({
  id: z.string(),
  position: z.number().int(),
  kind: z.enum(["calendar", "keyword"]),
  sourceId: z.string().nullable(),
  collection: z.string().nullable(),
  token: z.string().nullable(),
  matchMode: z.enum(["contains", "startsWith"]),
  purpose: z.enum(["private", "business"]).nullable(),
  /** The catalogue purpose beside the kind; null: the kind alone. */
  purposeKey: z.string().nullable(),
  nameTemplate: z.string().nullable(),
  placeId: z.string().nullable(),
});
export type CalendarRuleView = z.infer<typeof calendarRuleViewSchema>;

export function ruleView(r: CalendarRule): CalendarRuleView {
  const purpose = r.purpose === "private" || r.purpose === "business" ? r.purpose : null;
  return {
    id: r.id,
    position: r.position,
    kind: r.kind === "calendar" ? "calendar" : "keyword",
    sourceId: r.sourceId,
    collection: r.collection,
    token: r.token,
    matchMode: r.matchMode === "startsWith" ? "startsWith" : "contains",
    purpose,
    purposeKey: purpose ? r.purposeKey : null,
    nameTemplate: r.nameTemplate,
    placeId: r.placeId,
  };
}

export async function listRules(userId: string): Promise<CalendarRule[]> {
  return prisma.calendarRule.findMany({
    where: { userId },
    orderBy: [{ position: "asc" }, { id: "asc" }],
  });
}

/** Replaces the account's whole ordered list: the order IS the rule set. */
export async function replaceRules(
  userId: string,
  rules: readonly CalendarRuleInput[]
): Promise<CalendarRule[]> {
  if (rules.length > MAX_CALENDAR_RULES)
    throw new AppError("Too many calendar rules", 409, "CALENDAR_RULE_LIMIT");
  const sourceIds = [...new Set(rules.flatMap((r) => (r.sourceId ? [r.sourceId] : [])))];
  const placeIds = [...new Set(rules.flatMap((r) => (r.placeId ? [r.placeId] : [])))];
  const [sources, places] = await Promise.all([
    prisma.calendarSource.count({ where: { userId, id: { in: sourceIds } } }),
    prisma.place.count({ where: { userId, id: { in: placeIds } } }),
  ]);
  // Another account's calendar or place is "not found", never linked.
  if (sources !== sourceIds.length) throw new AppError("Calendar source not found", 404);
  if (places !== placeIds.length) throw new AppError("Place not found", 404);
  // A custom purpose must be the account's own; its declared kind is what the evidence reads.
  const purposes = await Promise.all(
    rules.map((r) => resolvePurposePair(userId, r.purpose, r.purposeKey))
  );
  await prisma.$transaction([
    prisma.calendarRule.deleteMany({ where: { userId } }),
    prisma.calendarRule.createMany({
      data: rules.map((r, position) => ({
        ...(purposes[position] ?? { purpose: null, purposeKey: null }),
        userId,
        position,
        kind: r.kind,
        sourceId: r.sourceId ?? null,
        collection: r.kind === "calendar" ? (r.collection ?? null) : null,
        token: r.kind === "keyword" ? (r.token ?? null) : null,
        matchMode: r.matchMode,
        nameTemplate: r.nameTemplate ?? null,
        placeId: r.kind === "keyword" ? (r.placeId ?? null) : null,
      })),
    }),
  ]);
  // A custom purpose deleted or re-kinded between the read above and this write is settled now.
  const customKeys = new Set(
    purposes.flatMap((p) => (p?.purposeKey?.startsWith("custom:") ? [p.purposeKey] : []))
  );
  for (const key of customKeys) await reconcileCustomPurposeKey(key);
  return listRules(userId);
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Where the token stands in the title at a word boundary, or -1. */
function tokenAt(title: string, token: string, mode: string): number {
  const boundary = `(?<![\\p{L}\\p{N}])${escape(token)}(?![\\p{L}\\p{N}])`;
  const re = new RegExp(mode === "startsWith" ? `^\\s*${boundary}` : boundary, "iu");
  const m = re.exec(title);
  return m ? m.index + m[0].length : -1;
}

export interface RuleOutcome {
  ruleId: string | null;
  kind: "calendar" | "keyword" | null;
  purpose: "private" | "business" | null;
  /** The rule's catalogue purpose beside its kind (`builtin:*` | `custom:*`), if it names one. */
  purposeKey: string | null;
  name: string;
  placeId: string | null;
  /**
   * A keyword rule's token ("WAR" of "WAR: Musterfirma"): the visit type a business trip's
   * name carries (spec 2026-12-01). The token, not the title after it: that part names the
   * customer here, and a customer never goes into a trip name (owner, 2026-12-01). Absent
   * for a calendar rule.
   */
  visitType?: string;
}

function fill(template: string, event: CalendarEvent, after: string): string {
  return template
    .replace(/\{title\}/g, event.title)
    .replace(/\{location\}/g, event.location ?? "")
    .replace(/\{titleAfterToken\}/g, after)
    .replace(/\s+/g, " ")
    .trim();
}

/** Whether the event was read from the named CalDAV collection (by display name or href). */
function inCollection(event: CalendarEvent, collection: string): boolean {
  const c = event.collection;
  if (!c) return false;
  const want = collection.trim().toLowerCase();
  return c.name.trim().toLowerCase() === want || c.href === collection.trim();
}

/** The first rule that matches the event, applied; without one the title and no purpose. */
export function applyRules(
  rules: readonly CalendarRuleView[],
  event: CalendarEvent,
  sourceId: string
): RuleOutcome {
  for (const rule of rules) {
    let after = "";
    if (rule.kind === "calendar") {
      if (rule.sourceId !== sourceId) continue;
      if (rule.collection && !inCollection(event, rule.collection)) continue;
    } else {
      if (rule.sourceId && rule.sourceId !== sourceId) continue;
      const end = rule.token ? tokenAt(event.title, rule.token, rule.matchMode) : -1;
      if (end < 0) continue;
      after = event.title
        .slice(end)
        .replace(/^[\s:–—-]+/, "")
        .trim();
    }
    const name = (rule.nameTemplate ? fill(rule.nameTemplate, event, after) : "") || event.title;
    return {
      ruleId: rule.id,
      kind: rule.kind,
      purpose: rule.purpose,
      purposeKey: rule.purpose ? (rule.purposeKey ?? null) : null,
      name: name.slice(0, NAME_CAP),
      placeId: rule.placeId,
      ...(rule.kind === "keyword" && rule.token?.trim()
        ? { visitType: rule.token.trim().slice(0, NAME_CAP) }
        : {}),
    };
  }
  return {
    ruleId: null,
    kind: null,
    purpose: null,
    purposeKey: null,
    name: event.title.slice(0, NAME_CAP),
    placeId: null,
  };
}
