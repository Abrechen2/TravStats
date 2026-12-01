/**
 * Mail intake (forgejo#313): booking mails read from a mailbox and proposed in
 * the inbox. Spec: docs/superpowers/specs/2026-10-17-mail-intake-design.md.
 */
import { registry } from "../registry";
import {
  addressResponseSchema,
  fileOriginalBodySchema,
  fileOriginalResultSchema,
  idParamsSchema,
  inboxSchema,
  instanceSourceBodySchema,
  instanceStatusSchema,
  mailIntakeStatusSchema,
  okSchema,
  personalSourceBodySchema,
  authservSuggestionSchema,
  runResultSchema,
  senderBodySchema,
  sourceViewSchema,
  testResultSchema,
  scanBodySchema,
  candidateIdsBodySchema,
  candidateListSchema,
  jobStartedBareSchema,
  ignoreBodySchema,
  ignoredLearnedSchema,
  dismissBodySchema,
  learnedResultSchema,
  ruleBodySchema,
  ruleListSchema,
  excludedListSchema,
  excludedParamsSchema,
  restoreResultSchema,
  blockResultSchema,
} from "../../../schemas/mailIntake";
import { errorContent } from "./shared";

const tags = ["Mail intake"];
const json = <T extends import("zod").ZodType>(schema: T) => ({ "application/json": { schema } });
const op = (
  method: "get" | "put" | "post" | "delete",
  path: string,
  summary: string,
  description: string,
  response: import("zod").ZodType,
  body?: import("zod").ZodType,
  withId = false
) =>
  registry.registerPath({
    method,
    path: `/mail-intake${path}`,
    summary,
    description,
    tags,
    request: {
      ...(withId ? { params: idParamsSchema } : {}),
      ...(body ? { body: { content: json(body) } } : {}),
    },
    responses: {
      200: { description: summary, content: json(response) },
      400: { description: "VALIDATION_FAILED", content: errorContent },
      404: {
        description: "MAIL_SOURCE_NOT_FOUND or MAIL_MESSAGE_NOT_FOUND",
        content: errorContent,
      },
      409: {
        description: "MAIL_INTAKE_OFF, NOT_CONFIGURED or MAIL_DOCUMENT_GONE",
        content: errorContent,
      },
    },
  });

op(
  "get",
  "",
  "This account's mail intake: its mailbox, forwarding address and allowed senders",
  "Everything is off until a mailbox is saved and switched on. The password is never returned " +
    "(`hasPassword`). `off` says whether the admin switched the service off.",
  mailIntakeStatusSchema
);
op(
  "put",
  "/source",
  "Save the account's own IMAP folder",
  "TLS or STARTTLS only. Omitting `password` keeps the stored one. A new host, user or folder " +
    "restarts the scan; mails already taken are never taken twice. The header pre-filter " +
    "(`prefilter`, on by default) downloads only mails whose sender domain, allowed address or " +
    "subject looks like a booking; `keepUnread` sets only `$TravStats`, never `\\Seen`; " +
    "`fetchFrom` positions a fresh cursor (`now` = only new mail, or the last 30/90/365 days).",
  sourceViewSchema,
  personalSourceBodySchema
);
op(
  "get",
  "/source/authserv-suggestion",
  "Suggest the folder's authserv-id",
  "Reads the newest kept mails of the account's own folder: the authserv-id of each one's " +
    "TOPMOST Authentication-Results header. A suggestion is answered only when at least ten " +
    "mails name the same id and no mail names another; it is never stored — the user confirms " +
    "it through `PUT /source` with `authservId`. `suggestion: null` otherwise.",
  authservSuggestionSchema
);
op(
  "delete",
  "/source",
  "Remove the IMAP folder",
  "Its mails stay as unfiled documents until the sweep.",
  okSchema
);
op(
  "post",
  "/source/test",
  "Test the connection",
  "Logs in and opens the folder; reads and changes no mail. A failure carries its own kind.",
  testResultSchema
);
op(
  "post",
  "/source/run",
  "Check the folder now",
  "Runs the same pass the 5-minute poll does. Rate limited per user.",
  runResultSchema
);
op(
  "post",
  "/address",
  "Issue (or replace) the personal forwarding address",
  "The previous address stops working at once. 409 NOT_CONFIGURED when the instance has no mailbox.",
  addressResponseSchema
);
op(
  "delete",
  "/address",
  "Revoke the forwarding address",
  "Mail sent to it is rejected from then on.",
  addressResponseSchema
);
op(
  "post",
  "/senders",
  "Allow a sender for the forwarding address",
  "Mail to the account's address from any other sender is rejected.",
  mailIntakeStatusSchema,
  senderBodySchema
);
op(
  "delete",
  "/senders/{id}",
  "Remove an allowed sender",
  "",
  mailIntakeStatusSchema,
  undefined,
  true
);
op(
  "get",
  "/inbox",
  "Cards for the inbox: proposals, rejections, failures",
  "Proposals only; no entry exists until the user confirms. `sourceProblem` repeats the settings card's error.",
  inboxSchema
);
op(
  "post",
  "/messages/{id}/dismiss",
  "Hide a card",
  "The mail stays an unfiled document until the sweep. `reason: marketing` teaches a narrow, " +
    "reversible deny rule and returns it as `learned`.",
  learnedResultSchema,
  dismissBodySchema,
  true
);
op(
  "post",
  "/messages/{id}/retry",
  "Read a failed or empty mail again",
  "Uses the kept original.",
  okSchema,
  undefined,
  true
);
op(
  "post",
  "/messages/{id}/file-original",
  "File the proposal's original mail with the entry created from it",
  "Links the kept .eml to the first entry of the proposal's domain created since `openedAt` " +
    "(never before the mail arrived). `entry: null` when none was created; the card then stays.",
  fileOriginalResultSchema,
  fileOriginalBodySchema,
  true
);
op(
  "post",
  "/messages/{id}/allow-sender",
  "Allow the sender of a rejected mail",
  "Takes effect for the next forward; the rejected mail was not kept.",
  okSchema,
  undefined,
  true
);
op(
  "get",
  "/instance",
  "The instance mailbox behind the forwarding addresses (admin)",
  "",
  instanceStatusSchema
);
op(
  "put",
  "/instance",
  "Save the instance mailbox (admin)",
  "`tlsMode: none` (plain IMAP) is accepted here only, for a LAN mail server.",
  instanceStatusSchema,
  instanceSourceBodySchema
);
op(
  "delete",
  "/instance",
  "Remove the instance mailbox (admin)",
  "Every forwarding address stops working.",
  okSchema
);
op(
  "post",
  "/instance/test",
  "Test the instance mailbox (admin)",
  "As the personal test.",
  testResultSchema
);

const jobStart = (
  path: string,
  summary: string,
  description: string,
  body: import("zod").ZodType
) =>
  registry.registerPath({
    method: "post",
    path: `/mail-intake${path}`,
    summary,
    description,
    tags,
    request: { body: { content: json(body) } },
    responses: {
      202: { description: "Started as a background job", content: json(jobStartedBareSchema) },
      400: { description: "VALIDATION_FAILED", content: errorContent },
      404: {
        description: "MAIL_SOURCE_NOT_FOUND or MAIL_CANDIDATE_NOT_FOUND",
        content: errorContent,
      },
      409: { description: "MAIL_INTAKE_OFF or MAIL_SCAN_RUNNING", content: errorContent },
    },
  });

jobStart(
  "/scan",
  "Search the mailbox for booking mails probably missing in TravStats",
  "A job over the whole folder or a date range, headers only (batched UID FETCH of the " +
    "envelope), through the same pre-filter as the intake. A mail that fails it leaves only the " +
    "skipped count. `resume` continues an interrupted or cancelled scan from its cursor.",
  scanBodySchema
);
op(
  "post",
  "/scan/cancel",
  "Stop the mailbox scan",
  "Stops after the current batch; the cursor stays for a later resume.",
  okSchema
);
op(
  "get",
  "/candidates",
  "The scan's list of booking mails probably missing",
  "Header fields only. Ignored mails are remembered and not listed again.",
  candidateListSchema
);
jobStart(
  "/candidates/import",
  "Import listed mails",
  "Downloads exactly these mails, runs the normal pipeline and flags them `$TravStats`.",
  candidateIdsBodySchema
);
op(
  "post",
  "/candidates/ignore",
  "Ignore listed mails",
  "Remembered: a later scan does not list them again. `reason: marketing` teaches a narrow, " +
    "reversible deny rule (exact address; for a sender that also books, one subject stem only).",
  ignoredLearnedSchema,
  ignoreBodySchema
);

const withParams = (
  method: "get" | "post" | "delete",
  path: string,
  summary: string,
  description: string,
  response: import("zod").ZodType,
  params: import("zod").ZodObject,
  body?: import("zod").ZodType
) =>
  registry.registerPath({
    method,
    path: `/mail-intake${path}`,
    summary,
    description,
    tags,
    request: { params, ...(body ? { body: { content: json(body) } } : {}) },
    responses: {
      200: { description: summary, content: json(response) },
      400: { description: "VALIDATION_FAILED or MAIL_RULE_INVALID", content: errorContent },
      404: {
        description: "MAIL_MESSAGE_NOT_FOUND, MAIL_CANDIDATE_NOT_FOUND or MAIL_RULE_NOT_FOUND",
        content: errorContent,
      },
      409: { description: "MAIL_INTAKE_OFF or MAIL_DOCUMENT_GONE", content: errorContent },
    },
  });

op(
  "get",
  "/excluded",
  "Mails the classifier kept out of the proposals",
  "Booking-sender mails classified as newsletter, review request, pre-arrival, loyalty " +
    "statement, account notice, unmatched change or lacking booking evidence — each with its " +
    "class and reason. Nothing here is deleted.",
  excludedListSchema
);
withParams(
  "post",
  "/excluded/{kind}/{id}/import",
  "Import an excluded mail anyway",
  "A header-only mail is downloaded as a job (`jobId`); a kept one returns to its proposal or " +
    "is read from its original (`status`). The classifier does not exclude it again.",
  restoreResultSchema,
  excludedParamsSchema
);
op(
  "post",
  "/excluded/message/{id}/attach",
  "Attach a suggested mail to its matched entry",
  "Pre-arrival and duplicate mails are never linked on their own (a sender can be forged, and " +
    "a linked document reaches shared trips): the link is written only on this confirmation.",
  okSchema,
  undefined,
  true
);
withParams(
  "post",
  "/excluded/{kind}/{id}/block",
  "Block the sender of an excluded mail",
  "Adds an exact-address deny rule, removable under the sender rules.",
  blockResultSchema,
  excludedParamsSchema
);
op(
  "get",
  "/rules",
  "The account's sender rules",
  "Allow lets a sender's mail be inspected, never past the evidence gate. Precedence: exact " +
    "address with subject stem, exact address, domain; deny beats allow at the same level.",
  ruleListSchema
);
op(
  "post",
  "/rules",
  "Add a sender rule",
  "`value` is an exact address or a domain (also its subdomains). The opposite rule at the " +
    "same place is replaced.",
  blockResultSchema,
  ruleBodySchema
);
op(
  "delete",
  "/rules/{id}",
  "Remove a sender rule",
  "Learned rules too.",
  okSchema,
  undefined,
  true
);
