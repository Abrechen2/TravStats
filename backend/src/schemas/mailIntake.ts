/**
 * Wire schemas of the mail-intake routes (forgejo#313). Bodies are strict — a
 * typo must not look like a save. A password is never part of a response:
 * `hasPassword` says whether one is stored.
 */
import { z } from "./zod";
import { MESSAGE_REASONS, SOURCE_ERROR_KINDS } from "../services/mailIntake/errors";
import { FETCH_FROM_OPTIONS } from "../services/mailIntake/constants";
import { isValidDomain } from "../services/mailIntake/prefilter";
import { MAIL_CLASSES } from "../services/mailIntake/classify/cues";
import { DISMISS_REASONS } from "../services/mailIntake/classify/rules";

const host = z.string().trim().min(1).max(253);
const port = z.number().int().min(1).max(65535);
const folder = z.string().trim().min(1).max(200);
const MAX_LIST = 300;
const domainList = z
  .array(z.string().trim().toLowerCase().refine(isValidDomain, "must be a domain like example.com"))
  .max(MAX_LIST);
const keywordList = z.array(z.string().trim().min(2).max(100)).max(MAX_LIST);
/** Days a settled per-mail row is kept; 0 keeps them (services/retention/privacyRetention.ts). */
const MAX_RETENTION_DAYS = 3650;
const retentionDays = z.number().int().min(0).max(MAX_RETENTION_DAYS);

/** The pre-filter and cursor settings a personal folder takes (privacy for a private INBOX). */
const prefilterFields = {
  prefilter: z.boolean().optional(),
  neverNewsletters: z.boolean().optional(),
  keepUnread: z.boolean().optional(),
  fetchFrom: z.enum(FETCH_FROM_OPTIONS).optional(),
  senderDomains: domainList.optional(),
  removedSenderDomains: domainList.optional(),
  subjectKeywords: keywordList.optional(),
  removedSubjectKeywords: keywordList.optional(),
  retentionDays: retentionDays.optional(),
};

export const personalSourceBodySchema = z.strictObject({
  host,
  port,
  tlsMode: z.enum(["tls", "starttls"]),
  username: z.string().trim().min(1).max(320),
  /** Absent keeps the stored one; required when the source is created. */
  password: z.string().min(1).max(500).optional(),
  folder,
  enabled: z.boolean().optional(),
  /**
   * The receiving provider's authserv-id. Needed for auto-attach: only the topmost
   * Authentication-Results header carrying it is believed. Absent keeps the stored one.
   */
  authservId: z.string().trim().max(253).nullable().optional(),
  ...prefilterFields,
});

export const instanceSourceBodySchema = z.strictObject({
  host,
  port,
  /** `none` (plain IMAP) is for an admin's own LAN mail server. */
  tlsMode: z.enum(["tls", "starttls", "none"]),
  username: z.string().trim().min(1).max(320),
  address: z.string().trim().email().max(320),
  /** The receiving provider's authserv-id; set, only its Authentication-Results is believed. */
  authservId: z.string().trim().max(253).nullable().optional(),
  password: z.string().min(1).max(500).optional(),
  folder: folder.default("INBOX"),
  enabled: z.boolean().optional(),
  retentionDays: retentionDays.optional(),
});

export const senderBodySchema = z.strictObject({
  address: z.string().trim().toLowerCase().email().max(320),
});

export const idParamsSchema = z.strictObject({ id: z.string().uuid() });

export const sourceViewSchema = z.object({
  host: z.string(),
  port: z.number(),
  tlsMode: z.enum(["tls", "starttls", "none"]),
  username: z.string(),
  address: z.string().nullable(),
  authservId: z.string().nullable(),
  folder: z.string(),
  enabled: z.boolean(),
  hasPassword: z.boolean(),
  lastRunAt: z.string().nullable(),
  lastOkAt: z.string().nullable(),
  lastError: z.enum(SOURCE_ERROR_KINDS).nullable(),
  lastErrorAt: z.string().nullable(),
  prefilter: z.boolean(),
  keepUnread: z.boolean(),
  fetchFrom: z.enum(FETCH_FROM_OPTIONS),
  senderDomains: z.array(z.string()),
  removedSenderDomains: z.array(z.string()),
  subjectKeywords: z.array(z.string()),
  removedSubjectKeywords: z.array(z.string()),
  /** Mails the header pre-filter left untouched, and mails read — counts only. */
  skippedCount: z.number(),
  processedCount: z.number(),
  /** Newsletters skipped before parsing (bulk headers, no booking signal). */
  newsletterSkippedCount: z.number(),
  /** "Nie Newsletter" (default on): a mail classified as an advert never becomes a proposal. */
  neverNewsletters: z.boolean(),
  /** Days a settled per-mail row (dismissed, resolved, nothing to do) is kept; 0 = keep. */
  retentionDays: z.number(),
});

export const mailIntakeStatusSchema = z.object({
  /** Why the feature is not usable for this account, or null when it is. */
  off: z.enum(["admin", "account", "forbidden"]).nullable(),
  source: sourceViewSchema.nullable(),
  /** The personal forwarding address (mode B), or null when none is available or issued. */
  address: z.string().nullable(),
  /** Whether the admin has set up and switched on the instance mailbox. */
  forwardingAvailable: z.boolean(),
  senders: z.array(z.object({ id: z.string(), address: z.string() })),
  /** The built-in pre-filter lists: shown read-only, each entry can be switched off per source. */
  prefilterDefaults: z.object({
    senderDomains: z.array(
      z.object({ domain: z.string(), brand: z.string(), kind: z.string().nullable() })
    ),
    keywords: z.object({ de: z.array(z.string()), en: z.array(z.string()) }),
  }),
});

/** `GET /source/authserv-suggestion`: a value the user may confirm, never one that is set. */
export const authservSuggestionSchema = z.object({
  suggestion: z.object({ authservId: z.string(), mailCount: z.number().int() }).nullable(),
});

export const instanceStatusSchema = z.object({ source: sourceViewSchema.nullable() });

export const testResultSchema = z.object({
  ok: z.boolean(),
  error: z.enum(SOURCE_ERROR_KINDS).nullable(),
});

export const runResultSchema = z.object({
  ran: z.boolean(),
  skipped: z.enum(["disabled", "service_off", "running", "missing"]).nullable(),
  error: z.enum(SOURCE_ERROR_KINDS).nullable(),
  seen: z.number(),
  proposed: z.number(),
  filtered: z.number(),
});

export const inboxItemSchema = z.object({
  id: z.string(),
  status: z.enum(["proposed", "rejected", "failed", "nothing"]),
  reason: z.enum(MESSAGE_REASONS).nullable(),
  from: z.string().nullable(),
  subject: z.string().nullable(),
  receivedAt: z.string().nullable(),
  domain: z.string().nullable(),
  found: z.number().nullable(),
  documentId: z.string().nullable(),
  /** When the unfiled mail is swept if nobody files it; null when it is not unfiled. */
  deletesAt: z.string().nullable(),
  /** What the classifier called the mail; null for a mail judged before it existed. */
  mailClass: z.enum(MAIL_CLASSES).nullable(),
  /** A change or cancellation of a matched booking: an update proposal for `entry`. */
  intent: z.enum(["change", "cancellation"]).nullable(),
  entry: z.object({ type: z.string(), id: z.string(), parentId: z.string().optional() }).nullable(),
});

export const inboxSchema = z.object({
  items: z.array(inboxItemSchema),
  /** A run of the user's own source failed: the same reason the settings card shows. */
  sourceProblem: z
    .object({ error: z.enum(SOURCE_ERROR_KINDS), at: z.string().nullable() })
    .nullable(),
});

export const okSchema = z.object({ ok: z.literal(true) });
export const addressResponseSchema = z.object({ address: z.string().nullable() });

export const fileOriginalBodySchema = z.strictObject({
  /** When the user opened the proposal; entries created from then on are the ones it produced. */
  openedAt: z.string().datetime(),
});

export const fileOriginalResultSchema = z.object({
  entry: z.object({ type: z.string(), id: z.string() }).nullable(),
});

// ---- "Postfach durchsuchen": the one-off header scan and its candidate list ----------------

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "must be YYYY-MM-DD");

export const scanBodySchema = z.strictObject({
  /** First day to look at; absent: the whole folder from its first mail. */
  since: day.optional(),
  /** Day after the last one (exclusive), as IMAP SEARCH BEFORE reads it. */
  before: day.optional(),
  /** Continue an interrupted or cancelled scan from its cursor. */
  resume: z.boolean().optional(),
});

export const candidateIdsBodySchema = z.strictObject({
  ids: z.array(z.string().uuid()).min(1).max(500),
});

export const jobStartedBareSchema = z.object({ jobId: z.string().uuid() });

export const scanViewSchema = z.object({
  status: z.enum(["running", "done", "cancelled", "interrupted", "failed"]),
  since: z.string().nullable(),
  before: z.string().nullable(),
  total: z.number(),
  scanned: z.number(),
  /** Mails the pre-filter left untouched: counted, nothing else kept. */
  skipped: z.number(),
  /** Booking mails already in TravStats (reference or Message-ID). */
  matched: z.number(),
  candidates: z.number(),
  /** Booking-sender mails the classifier excluded (newsletter, review request, …). */
  excluded: z.number(),
  error: z.string().nullable(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
});

export const candidateListSchema = z.object({
  scan: scanViewSchema.nullable(),
  items: z.array(
    z.object({
      id: z.string(),
      receivedAt: z.string().nullable(),
      from: z.string().nullable(),
      subject: z.string().nullable(),
      brand: z.string().nullable(),
      guessedDomain: z.string().nullable(),
      /** `likely_present`: the brand has an entry near this date — maybe already recorded. */
      matchHint: z.enum(["likely_present"]).nullable(),
      mailClass: z.enum(MAIL_CLASSES).nullable(),
      status: z.enum(["open", "failed"]),
      /** Why an import failed: `mail_gone` or `mail_too_large`. */
      reason: z.string().nullable(),
    })
  ),
  ignoredCount: z.number(),
});

export const ignoredResultSchema = z.object({ ignored: z.number() });

export const dismissReasonSchema = z.enum(DISMISS_REASONS);

/** "Ignorieren" with an optional reason; "Werbung" teaches a narrow, reversible rule. */
export const ignoreBodySchema = z.strictObject({
  ids: z.array(z.string().uuid()).min(1).max(500),
  reason: dismissReasonSchema.optional(),
});

export const dismissBodySchema = z.strictObject({ reason: dismissReasonSchema.optional() });

export const ruleSchema = z.object({
  id: z.string(),
  effect: z.enum(["allow", "deny"]),
  scope: z.enum(["address", "domain"]),
  value: z.string(),
  /** Learned rules for a mixed sender apply to one subject stem only; "" = every subject. */
  subjectStem: z.string(),
  origin: z.enum(["user", "learned"]),
  reason: z.string().nullable(),
  createdAt: z.string(),
});

export const learnedResultSchema = z.object({
  ok: z.literal(true),
  learned: ruleSchema.nullable(),
});
export const ignoredLearnedSchema = z.object({
  ignored: z.number(),
  learned: z.array(ruleSchema),
});

export const ruleBodySchema = z.strictObject({
  effect: z.enum(["allow", "deny"]),
  /** An exact address (`a@b.de`) or a domain (`b.de`, also matching its subdomains). */
  value: z.string().trim().min(3).max(320),
});

export const ruleListSchema = z.object({ rules: z.array(ruleSchema) });

export const excludedParamsSchema = z.strictObject({
  kind: z.enum(["candidate", "message"]),
  id: z.string().uuid(),
});

export const excludedListSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      /** `candidate`: header fields only, re-downloaded on import; `message`: a kept original. */
      kind: z.enum(["candidate", "message"]),
      receivedAt: z.string().nullable(),
      from: z.string().nullable(),
      subject: z.string().nullable(),
      mailClass: z.enum(MAIL_CLASSES).nullable(),
      reason: z.string().nullable(),
      /** The kept original, for a kept mail; null for a header-only one. */
      documentId: z.string().nullable(),
      /** The matched entry an attach suggestion would link the mail to once the user confirms. */
      attachTo: z.object({ type: z.string(), id: z.string() }).nullable(),
    })
  ),
});

export const restoreResultSchema = z.object({
  /** A header-only mail is downloaded as a job; a kept one is proposed at once. */
  jobId: z.string().uuid().nullable(),
  status: z.string().nullable(),
});

export const blockResultSchema = z.object({ rule: ruleSchema });
