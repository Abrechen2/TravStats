/**
 * The original mail behind an import result, for the overlay that shows it next to what the
 * server read from it. The HTML is untrusted third-party markup: it is cut down to an allow-list
 * here AND shown by clients only inside a sandboxed iframe. No remote content survives — an
 * image becomes a placeholder, so opening a mail sends no tracking pixel.
 */
import { prisma } from "../../../db";
import { AppError } from "../../../middleware/errorHandler";
import { headerText, parseMimeMessage } from "../../email/mimeMessage";
import {
  createSpan,
  elementsBelow,
  innerHtmlOf,
  parseHtmlDocument,
  removeNode,
  replaceNode,
  selectFirst,
  textOf,
} from "../../html/htmlDocument";
import { readKept } from "../keptOriginal";
import { ownResult } from "./actions";

export interface MailView {
  subject: string | null;
  from: string | null;
  date: string | null;
  text: string;
  /** A complete, sanitised HTML document (carries its own CSP), or absent. */
  html?: string;
}

const ALLOWED_TAGS = new Set([
  "html",
  "body",
  "div",
  "span",
  "p",
  "br",
  "hr",
  "a",
  "b",
  "strong",
  "i",
  "em",
  "u",
  "s",
  "small",
  "sub",
  "sup",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "td",
  "th",
  "caption",
  "blockquote",
  "pre",
  "code",
  "center",
  "font",
]);
const ALLOWED_ATTRS = new Set(["colspan", "rowspan", "align", "valign", "width", "height", "dir"]);
/** The `style` attribute only when it cannot fetch anything or hide its payload in an escape. */
const RISKY_STYLE = /url\s*\(|\\|expression|@import|behavior|javascript:/i;
const SAFE_HREF = /^(https?:|mailto:|tel:)/i;
export const IMAGE_PLACEHOLDER = "[image removed]";

/** `default-src 'none'`: nothing loads, whatever slipped through the allow-list. */
const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";

export function sanitizeMailHtml(html: string): string | null {
  const doc = parseHtmlDocument(html);
  for (const el of elementsBelow(doc)) {
    if (/^(script|style|head)$/.test(el.name)) removeNode(el);
  }
  // parse5 always builds a body, except for a frameset page — which shows nothing here either.
  const body = selectFirst("body", doc);
  // Nothing readable besides images (an image-only mail): the plain text is the better view.
  if (!body || !textOf(body).trim()) return null;
  for (const img of elementsBelow(body)) {
    if (img.name !== "img") continue;
    const alt = (img.attribs.alt ?? "").trim();
    replaceNode(img, [createSpan(alt ? `[${alt}]` : IMAGE_PLACEHOLDER)]);
  }
  for (const el of elementsBelow(body)) {
    const tag = el.name.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) {
      // Script-like content is dropped with its text; harmless wrappers keep their children.
      if (
        /^(script|style|iframe|frame|frameset|object|embed|svg|math|template|noscript|head|title|textarea|select|button|audio|video|canvas|applet)$/.test(
          tag
        )
      ) {
        removeNode(el);
      } else {
        replaceNode(el, [...el.children]);
      }
      continue;
    }
    for (const [name, value] of Object.entries(el.attribs)) {
      const lower = name.toLowerCase();
      if (lower === "href" && tag === "a") {
        if (!SAFE_HREF.test(value.trim())) delete el.attribs[name];
      } else if (lower === "style") {
        if (RISKY_STYLE.test(value)) delete el.attribs[name];
      } else if (!ALLOWED_ATTRS.has(lower)) {
        delete el.attribs[name];
      }
    }
    // Links open nowhere from the sandbox, and never leak a referrer.
    if (tag === "a") {
      el.attribs.rel = "noreferrer noopener";
      el.attribs.target = "_blank";
    }
  }
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">` +
    `<base target="_blank"></head><body>${innerHtmlOf(body)}</body></html>`
  );
}

export async function viewMail(userId: string, resultId: string): Promise<MailView> {
  const row = await ownResult(userId, resultId);
  if (!row.documentId) {
    throw new AppError("This result has no kept mail", 404, "MAIL_DOCUMENT_GONE");
  }
  const raw = await readKept(userId, row.documentId);
  const message = parseMimeMessage(raw);
  const facts = row.messageId
    ? await prisma.mailIntakeMessage.findFirst({
        where: { id: row.messageId, userId },
        select: { receivedAt: true, fromAddress: true, subject: true },
      })
    : null;
  const headerDate = headerText(message, "date");
  const parsedDate = headerDate ? new Date(headerDate) : null;
  const date =
    parsedDate && !Number.isNaN(parsedDate.getTime())
      ? parsedDate.toISOString()
      : (facts?.receivedAt?.toISOString() ?? null);
  const html = message.html ? sanitizeMailHtml(message.html) : null;
  return {
    subject: headerText(message, "subject") ?? facts?.subject ?? null,
    from: headerText(message, "from") ?? facts?.fromAddress ?? null,
    date,
    text: message.text,
    ...(html ? { html } : {}),
  };
}
