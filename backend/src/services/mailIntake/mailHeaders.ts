/**
 * What the pipeline reads from a fetched mail's header block, and the
 * authorisation decision built on it (spec §5).
 */
import { headerText, parseMimeMessage, type MimeMessage } from "../email/mimeMessage";

export interface MailHeaders {
  message: MimeMessage;
  messageId: string | null;
  subject: string | null;
  from: string | null;
  /** Header values a plus-address can appear in. */
  recipientValues: string[];
  sentAt: Date | null;
  authResults: string | null;
  dmarc: "pass" | "fail" | "none";
}

const ADDR_SPEC = /^[^\s@<>()[\]",;:\\]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?$/;

/**
 * The addr-spec of a From header value, or null unless there is EXACTLY one
 * mailbox. Quoted strings (display names) and comments are skipped, not
 * scanned: `"a@b.example" <c@d.example>` is c@d.example, and a list or a group
 * is refused rather than reduced to its first entry. Works on the RAW value —
 * a decoded encoded-word could otherwise smuggle `<` and `@` into the name.
 */
export function singleAddress(value: string): string | null {
  let name = "";
  let angle = "";
  // 0 = no angle-addr yet, 1 = inside <…>, 2 = closed. Only one is ever allowed.
  let state: 0 | 1 | 2 = 0;
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (quoted) {
      if (ch === "\\") i += 1;
      else if (ch === '"') quoted = false;
      continue;
    }
    if (depth > 0) {
      if (ch === "\\") i += 1;
      else if (ch === "(") depth += 1;
      else if (ch === ")") depth -= 1;
      continue;
    }
    if (ch === '"') {
      if (state === 2) return null;
      quoted = true;
    } else if (ch === "(") depth += 1;
    else if (ch === "<") {
      // A second "<", also inside the first, makes the address ambiguous.
      if (state !== 0) return null;
      state = 1;
    } else if (ch === ">") {
      if (state !== 1) return null;
      state = 2;
    } else if (ch === "," || ch === ";" || (ch === ":" && state === 0)) {
      // A list, or a group ("name: a, b;") — more than one mailbox, or none we can trust.
      return null;
    } else if (state === 1) angle += ch;
    else if (state === 2) {
      // Anything but whitespace after the closing ">" is a second thing in the header.
      if (!/\s/.test(ch)) return null;
    } else name += ch;
  }
  if (quoted || depth > 0 || state === 1) return null;
  const candidate = (state === 2 ? angle : name).trim();
  return ADDR_SPEC.test(candidate) ? candidate.toLowerCase() : null;
}

/** The From address of a raw mail: one From header, one mailbox, else null. */
export function fromAddressOf(raw: Buffer): string | null {
  const values = headerLines(raw)
    .map((line) => /^from:\s*(.*)$/i.exec(line))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => m[1]);
  return values.length === 1 ? singleAddress(values[0]) : null;
}

/** The header block of a raw mail, unfolded, as lines. */
function headerLines(raw: Buffer): string[] {
  const text = raw.toString("latin1");
  const end = text.search(/\r?\n\r?\n/);
  const block = end === -1 ? text : text.slice(0, end);
  return block.replace(/\r?\n[ \t]+/g, " ").split(/\r?\n/);
}

/**
 * The Authentication-Results value to believe. The receiving provider PREPENDS
 * its own, so the topmost is the provider's and any further down was written by
 * someone upstream — a header the sender wrote is not evidence. With a
 * configured authserv-id only a header carrying exactly that id counts, so a
 * forged one cannot win even by being first.
 */
export function authResultsOf(raw: Buffer, authservId: string | null): string | null {
  for (const line of headerLines(raw)) {
    const match = /^authentication-results:\s*(.*)$/i.exec(line);
    if (!match) continue;
    const value = match[1];
    const id = value.split(";")[0].trim().split(/\s+/)[0].toLowerCase();
    if (!authservId || id === authservId.trim().toLowerCase()) return value;
  }
  return null;
}

/**
 * The TOPMOST Authentication-Results header, and only when the configured receiver wrote it.
 * The receiving provider prepends its header, so anything further down was written before it —
 * possibly by the sender. No configured authserv-id → null: nothing counts as authenticated.
 * Used where a verdict acts without the user (mail import auto-attach).
 */
export function topAuthResultsOf(raw: Buffer, authservId: string | null): string | null {
  const wanted = authservId?.trim().toLowerCase();
  if (!wanted) return null;
  for (const line of headerLines(raw)) {
    const match = /^authentication-results:\s*(.*)$/i.exec(line);
    if (!match) continue;
    const id = match[1].split(";")[0].trim().split(/\s+/)[0].toLowerCase();
    return id === wanted ? match[1] : null;
  }
  return null;
}

/**
 * The authserv-id of the TOPMOST Authentication-Results header, lower-cased, or null when the
 * mail carries none. Evidence for a suggestion only: on a single mail the sender may have
 * written it (a receiver that adds no header of its own leaves the sender's on top).
 */
export function topAuthservIdOf(raw: Buffer): string | null {
  for (const line of headerLines(raw)) {
    const match = /^authentication-results:\s*(.*)$/i.exec(line);
    if (!match) continue;
    return match[1].split(";")[0].trim().split(/\s+/)[0].toLowerCase() || null;
  }
  return null;
}

/**
 * The header value with RFC 8601 comments `(…)` and quoted strings removed. Both
 * carry text the sender controls — the SPF comment echoes the envelope sender,
 * whose quoted local part may read `dmarc=pass header.from=<brand>` — so a verdict
 * is never read out of them. A quoted string leaves `""` behind, a comment a space.
 * Unbalanced input (an open quote or comment) is refused as a whole: null.
 */
export function withoutCommentsAndQuotes(value: string): string | null {
  let out = "";
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (quoted) {
      if (ch === "\\") i += 1;
      else if (ch === '"') {
        quoted = false;
        out += '""';
      }
      continue;
    }
    if (depth > 0) {
      if (ch === "\\") i += 1;
      else if (ch === "(") depth += 1;
      else if (ch === ")") {
        depth -= 1;
        if (depth === 0) out += " ";
      }
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === "(") depth += 1;
    else out += ch;
  }
  return quoted || depth > 0 ? null : out;
}

export interface ResultClause {
  /** The method, lower-cased: `dmarc`, `dkim`, `spf`, … */
  method: string;
  /** Its result, lower-cased: `pass`, `fail`, … */
  result: string;
  /** `ptype.property` (lower-cased) → value, e.g. `header.from` → `example.com`. */
  props: Map<string, string>;
}

/**
 * The resinfo clauses of an Authentication-Results value: comments and quoted
 * strings stripped, the authserv-id part dropped, and `method=result` read only
 * at the START of a `;`-separated clause. Null when the value does not parse.
 */
export function resultClauses(authResults: string | null): ResultClause[] | null {
  if (!authResults) return null;
  const clean = withoutCommentsAndQuotes(authResults);
  if (clean === null) return null;
  const clauses: ResultClause[] = [];
  for (const part of clean.split(";").slice(1)) {
    const head = /^\s*([a-z0-9_-]+)(?:\/\d+)?\s*=\s*([a-z0-9_-]+)(.*)$/i.exec(part);
    if (!head) continue;
    const props = new Map<string, string>();
    for (const m of head[3].matchAll(/(?:^|\s)([a-z0-9_-]+\.[a-z0-9_.-]+)\s*=\s*(\S+)/gi)) {
      const key = m[1].toLowerCase();
      if (!props.has(key)) props.set(key, m[2].toLowerCase());
    }
    clauses.push({ method: head[1].toLowerCase(), result: head[2].toLowerCase(), props });
  }
  return clauses;
}

/**
 * DMARC's verdict FOR THE FROM ADDRESS. `pass` only when the dmarc clause says
 * pass and names `header.from` as the From address's own domain — a pass for
 * some other domain, or one that names none, authorises nothing.
 */
export function dmarcOf(
  authResults: string | null,
  fromAddress: string | null
): "pass" | "fail" | "none" {
  const clause = resultClauses(authResults)?.find((c) => c.method === "dmarc");
  if (!clause) return "none";
  if (clause.result === "fail") return "fail";
  if (clause.result !== "pass") return "none";
  const aligned = clause.props.get("header.from");
  if (!aligned) return "none";
  const domain = fromAddress?.split("@")[1]?.toLowerCase();
  return domain && aligned === domain ? "pass" : "none";
}

export function readHeaders(raw: Buffer, authservId: string | null = null): MailHeaders {
  const message = parseMimeMessage(raw);
  const get = (name: string): string | undefined => headerText(message, name);
  const from = fromAddressOf(raw);
  const date = get("date") ? new Date(get("date")!) : null;
  const authResults = authResultsOf(raw, authservId);
  const rawId = get("message-id")?.trim();
  return {
    message,
    messageId: rawId ? rawId.slice(0, 300) : null,
    subject: get("subject")?.trim().slice(0, 300) || null,
    from,
    recipientValues: [
      get("delivered-to"),
      get("x-original-to"),
      get("envelope-to"),
      get("x-envelope-to"),
      get("to"),
      get("cc"),
    ].filter((v): v is string => !!v),
    sentAt: date && !Number.isNaN(date.getTime()) ? date : null,
    authResults,
    dmarc: dmarcOf(authResults, from),
  };
}
