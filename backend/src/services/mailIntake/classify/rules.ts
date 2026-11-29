/**
 * The user's allow/deny rules for the mail intake, and what a dismissal teaches.
 *
 * Precedence, most specific first:
 *   1. an exact-address rule scoped to a subject stem (only learned rules carry one),
 *   2. an exact-address rule,
 *   3. a domain rule (the domain and its subdomains).
 * At the same level deny beats allow. So `allow buchung@x.de` carves one address out of a
 * denied `x.de`, and a learned "this subject from this address is an advert" never blocks
 * the address's other subjects.
 *
 * `allow` only lets a mail be inspected (it passes the header pre-filter); it never bypasses
 * the evidence gate. `deny` excludes the mail, visibly, with "Absender gesperrt".
 */
import { prisma } from "../../../db";
import { AppError } from "../../../middleware/errorHandler";
import { isValidDomain, normalizeDomain, normalizeText } from "../prefilter";
import type { SenderProfile } from "./senderProfiles";

export type RuleEffect = "allow" | "deny";
export type RuleScope = "address" | "domain";
export const DISMISS_REASONS = ["marketing", "already", "not_mine"] as const;
export type DismissReason = (typeof DISMISS_REASONS)[number];

export interface Rule {
  id: string;
  effect: RuleEffect;
  scope: RuleScope;
  value: string;
  subjectStem: string;
  origin: "user" | "learned";
  reason: string | null;
  createdAt: string;
}

type RuleRow = NonNullable<Awaited<ReturnType<typeof prisma.mailIntakeRule.findFirst>>>;

const viewOf = (row: RuleRow): Rule => ({
  id: row.id,
  effect: row.effect as RuleEffect,
  scope: row.scope as RuleScope,
  value: row.value,
  subjectStem: row.subjectStem,
  origin: row.origin === "learned" ? "learned" : "user",
  reason: row.reason,
  createdAt: row.createdAt.toISOString(),
});

/** A subject without numbers, dates or codes, so "Angebot KW 12" and "Angebot KW 13" match. */
export function subjectStem(subject: string | null): string {
  return normalizeText(subject ?? "")
    .replace(/[^a-z ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}

const ADDRESS_RE = /^[^\s@<>()[\]",;:\\]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,63}$/;

/** Reads "a@b.de" as an address rule and "b.de" / "@b.de" as a domain rule; null if neither. */
export function parseRuleValue(raw: string): { scope: RuleScope; value: string } | null {
  const value = raw.trim().toLowerCase();
  if (ADDRESS_RE.test(value)) return { scope: "address", value };
  const domain = normalizeDomain(value);
  return isValidDomain(domain) ? { scope: "domain", value: domain } : null;
}

export async function listRules(userId: string): Promise<Rule[]> {
  const rows = await prisma.mailIntakeRule.findMany({
    where: { userId },
    orderBy: [{ origin: "asc" }, { createdAt: "desc" }],
  });
  return rows.map(viewOf);
}

export async function addRule(
  userId: string,
  effect: RuleEffect,
  raw: string,
  extra: { subjectStem?: string; origin?: "user" | "learned"; reason?: string | null } = {}
): Promise<Rule> {
  const parsed = parseRuleValue(raw);
  if (!parsed) throw new AppError("Not an address or domain", 400, "MAIL_RULE_INVALID");
  const stem = parsed.scope === "address" ? (extra.subjectStem ?? "") : "";
  const key = { userId, effect, scope: parsed.scope, value: parsed.value, subjectStem: stem };
  // The opposite rule at exactly the same place would leave the precedence to chance: replace it.
  await prisma.mailIntakeRule.deleteMany({
    where: { ...key, effect: effect === "allow" ? "deny" : "allow" },
  });
  const row = await prisma.mailIntakeRule.upsert({
    where: { userId_effect_scope_value_subjectStem: key },
    create: { ...key, origin: extra.origin ?? "user", reason: extra.reason ?? null },
    update: {},
  });
  return viewOf(row);
}

export async function deleteRule(userId: string, id: string): Promise<void> {
  const { count } = await prisma.mailIntakeRule.deleteMany({ where: { id, userId } });
  if (count === 0) throw new AppError("No such rule", 404, "MAIL_RULE_NOT_FOUND");
}

export interface RuleSet {
  rules: Array<Pick<Rule, "effect" | "scope" | "value" | "subjectStem">>;
}

export async function loadRuleSet(userId: string | null): Promise<RuleSet> {
  if (!userId) return { rules: [] };
  const rows = await prisma.mailIntakeRule.findMany({
    where: { userId },
    select: { effect: true, scope: true, value: true, subjectStem: true },
  });
  return {
    rules: rows.map((r) => ({ ...r, effect: r.effect as RuleEffect, scope: r.scope as RuleScope })),
  };
}

const domainOf = (address: string): string | null => {
  const at = address.lastIndexOf("@");
  return at > 0 ? address.slice(at + 1).toLowerCase() : null;
};

const pick = (effects: RuleEffect[]): RuleEffect | null =>
  effects.includes("deny") ? "deny" : effects.includes("allow") ? "allow" : null;

/** What the user's rules say about a mail, by the precedence above; null when none applies. */
export function ruleVerdict(
  set: RuleSet,
  from: string | null,
  subject: string | null
): RuleEffect | null {
  if (!from || set.rules.length === 0) return null;
  const address = from.toLowerCase();
  const stem = subjectStem(subject);
  const scoped = set.rules.filter(
    (r) =>
      r.scope === "address" && r.value === address && r.subjectStem !== "" && r.subjectStem === stem
  );
  const scopedVerdict = pick(scoped.map((r) => r.effect));
  if (scopedVerdict) return scopedVerdict;
  const exact = pick(
    set.rules
      .filter((r) => r.scope === "address" && r.value === address && r.subjectStem === "")
      .map((r) => r.effect)
  );
  if (exact) return exact;
  const domain = domainOf(address);
  if (!domain) return null;
  return pick(
    set.rules
      .filter((r) => r.scope === "domain" && (domain === r.value || domain.endsWith(`.${r.value}`)))
      .map((r) => r.effect)
  );
}

/** The domains the user allowed, for the header pre-filter. */
export function allowedDomains(set: RuleSet): string[] {
  return set.rules.filter((r) => r.scope === "domain" && r.effect === "allow").map((r) => r.value);
}

/**
 * What one dismissal teaches. Only "Werbung" teaches anything, and always a narrow, reversible
 * rule on the exact address: for a sender that also sends bookings (mixed or transactional)
 * scoped to this subject stem, so the next real confirmation from it still arrives.
 * "Schon drin" and "Nicht meins" say nothing about the sender.
 */
export async function learnFromDismissal(
  userId: string,
  mail: { from: string | null; subject: string | null; profile: SenderProfile },
  reason: DismissReason
): Promise<Rule | null> {
  if (reason !== "marketing" || !mail.from || !parseRuleValue(mail.from)) return null;
  const sendsBookings = mail.profile === "mixed" || mail.profile === "transactional";
  const stem = sendsBookings ? subjectStem(mail.subject) : "";
  // A mixed sender with an empty subject would otherwise get a whole-address block.
  if (sendsBookings && stem === "") return null;
  return addRule(userId, "deny", mail.from, { subjectStem: stem, origin: "learned", reason });
}
