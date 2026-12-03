/**
 * A strict reader for Authentication-Results values (RFC 8601). Comments and
 * quoted strings carry text the sender controls — a receiver echoes the
 * envelope sender, quoted local part and all, into the SPF comment — so a
 * verdict is never read out of them, and anything that does not tokenise
 * cleanly is refused as a whole. A refused header is no evidence: callers treat
 * `null` as unauthenticated.
 */

/** Quoted content that may stand as itself: a domain or a bare word, nothing that parses. */
const PLAIN_QUOTED = /^[A-Za-z0-9.-]+$/;
/** Marks where a quoted string stood; never part of a method, a result or a token. */
const Q = "\u0001";

export interface ResultClause {
  /** The method, lower-cased: `dmarc`, `dkim`, `spf`, … */
  method: string;
  /** Its result, lower-cased: `pass`, `fail`, … */
  result: string;
  /** `ptype.property` (lower-cased) → value, e.g. `header.from` → `example.com`. */
  props: Map<string, string>;
}

/**
 * The value with comments and quoted strings removed. Quoted strings are
 * tracked at every comment depth: inside one, `(`, `)` and `;` are literal and a
 * backslash escapes the next character. A top-level quoted string becomes a
 * marked value `Q…Q` that keeps its content only when that is a plain
 * domain-like word (`header.from="x.example"`); the mark keeps it out of any
 * method or result. A comment leaves a space. Anything left open, or a `)`
 * without its `(`, refuses the whole value: null.
 */
export function withoutCommentsAndQuotes(value: string): string | null {
  let out = "";
  let depth = 0;
  let quoted = false;
  let content = "";
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i];
    if (quoted) {
      if (ch === "\\") {
        i += 1;
        content += "\\"; // an escape never counts as a plain word
      } else if (ch === '"') {
        quoted = false;
        if (depth === 0) out += `${Q}${PLAIN_QUOTED.test(content) ? content : ""}${Q}`;
      } else content += ch;
      continue;
    }
    if (ch === '"') content = "";
    if (ch === "\\" && depth > 0) i += 1;
    else if (ch === '"') quoted = true;
    else if (ch === "(") depth += 1;
    else if (ch === ")") {
      if (depth === 0) return null;
      depth -= 1;
      if (depth === 0) out += " ";
    } else if (depth === 0) out += ch;
  }
  return quoted || depth > 0 ? null : out;
}

const METHOD_RESULT = /^([a-z0-9_-]+)(?:\/\d+)?=([a-z0-9_-]+)$/i;
const PROPERTY = /^([a-z0-9_-]+(?:\.[a-z0-9_-]+)*)=(.+)$/i;
/**
 * A token (domain, selector, IP, base64 fragment), an addr-spec whose local part is RFC 5322
 * dot-atom text or a quoted string, or a quoted value. None of those characters can end a word, a clause or a comment, and a
 * word is one property, so an `=` inside its value (SRS, VERP) never starts another one.
 */
const PVALUE = new RegExp(
  "^(?:" +
    `${Q}[A-Za-z0-9.-]*${Q}` + // a quoted value
    "|[A-Za-z0-9._+/:-]+=*" + // a token
    `|(?:[A-Za-z0-9.!#$%&'*+/=?^_\`{|}~-]*|${Q}[A-Za-z0-9.-]*${Q})` + // a local part, maybe quoted
    "@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?" +
    ")$"
);

/** One `;`-separated resinfo, or null when any word of it does not fit the grammar. */
function parseClause(text: string): ResultClause | null {
  const words = text
    .trim()
    // `key = value` → `key=value`: spaces around "=" are allowed folding whitespace.
    .replace(/\s*=\s*/g, "=")
    .split(/\s+/);
  const head = METHOD_RESULT.exec(words[0] ?? "");
  if (!head) return null;
  const props = new Map<string, string>();
  for (const word of words.slice(1)) {
    const prop = PROPERTY.exec(word);
    if (!prop || !PVALUE.test(prop[2])) return null;
    const key = prop[1].toLowerCase();
    // A property named twice in one clause is ambiguous: refuse rather than pick one.
    if (props.has(key)) return null;
    props.set(key, prop[2].split(Q).join("").toLowerCase());
  }
  return { method: head[1].toLowerCase(), result: head[2].toLowerCase(), props };
}

/**
 * The resinfo clauses of an Authentication-Results value, or null when the
 * value does not parse. The authserv-id part (it holds no "=") is skipped; a
 * receiver that omits it (Microsoft) starts directly with a clause.
 */
export function resultClauses(authResults: string | null): ResultClause[] | null {
  if (!authResults) return null;
  const clean = withoutCommentsAndQuotes(authResults);
  if (clean === null) return null;
  const parts = clean.split(";").map((p) => p.trim());
  const body = parts[0].includes("=") ? parts : parts.slice(1);
  const clauses: ResultClause[] = [];
  for (const part of body) {
    if (part === "" || part.toLowerCase() === "none") continue;
    const clause = parseClause(part);
    if (!clause) return null;
    clauses.push(clause);
  }
  return clauses;
}

/** The single dmarc clause, or null when there is none or more than one. */
export function soleDmarcClause(clauses: ResultClause[] | null): ResultClause | null {
  const dmarc = (clauses ?? []).filter((c) => c.method === "dmarc");
  return dmarc.length === 1 ? dmarc[0] : null;
}

/**
 * The domains with a DKIM pass, or null when the header contradicts itself: a
 * signing domain reported both as pass and as something else.
 */
export function dkimPassDomains(clauses: ResultClause[] | null): string[] | null {
  const byDomain = new Map<string, Set<string>>();
  for (const c of clauses ?? []) {
    if (c.method !== "dkim") continue;
    // Gmail names the signer only as header.i (the AUID, the signing domain or below it).
    const signer = c.props.get("header.d") ?? c.props.get("header.i")?.split("@")[1] ?? "";
    const results = byDomain.get(signer) ?? new Set<string>();
    results.add(c.result);
    byDomain.set(signer, results);
  }
  const passes: string[] = [];
  for (const [domain, results] of byDomain) {
    if (results.has("pass") && results.size > 1) return null;
    if (results.has("pass") && domain) passes.push(domain);
  }
  return passes;
}
