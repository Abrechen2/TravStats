/**
 * The original mail behind an import result, for the overlay that shows it next to what the
 * server read from it. The HTML is untrusted third-party markup: it is cut down to an allow-list
 * here AND shown by clients only inside a sandboxed iframe. No remote content survives — an
 * image becomes a placeholder, so opening a mail sends no tracking pixel.
 */
import {
  defaultTreeAdapter as tree,
  type DefaultTreeAdapterTypes as HtmlTree,
  html as htmlSpec,
  parse,
  serialize,
} from "parse5";

import { prisma } from "../../../db";
import { AppError } from "../../../middleware/errorHandler";
import { headerText, parseMimeMessage } from "../../email/mimeMessage";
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

const DROP_SUBTREE =
  /^(script|style|iframe|frame|frameset|object|embed|svg|math|template|noscript|head|title|textarea|select|button|audio|video|canvas|applet)$/;

function allowedAttributes(element: HtmlTree.Element) {
  const attrs = element.attrs.filter(({ name, value, namespace }) => {
    if (namespace) return false;
    if (name === "href" && element.tagName === "a") return SAFE_HREF.test(value.trim());
    if (name === "style") return !RISKY_STYLE.test(value);
    return ALLOWED_ATTRS.has(name);
  });
  if (element.tagName === "a") {
    attrs.push({ name: "rel", value: "noreferrer noopener" }, { name: "target", value: "_blank" });
  }
  return attrs;
}

/** Rebuild from permitted HTML only, so no raw markup is copied into the preview. */
export function sanitizeMailHtml(html: string): string | null {
  const document = parse(html);
  const root = document.childNodes.find(tree.isElementNode);
  const body = root?.childNodes.find((node) => node.nodeName === "body");
  if (!body || !tree.isElementNode(body)) return null;
  const output = tree.createDocumentFragment();
  let readable = false;

  function copy(source: HtmlTree.Element, target: HtmlTree.ParentNode, depth: number): boolean {
    // Limit both the walk and the serializer's recursion. The text view is always available.
    if (depth > 128) return false;
    for (const child of source.childNodes) {
      if (tree.isTextNode(child)) {
        if (child.value.trim()) readable = true;
        tree.insertText(target, child.value);
        continue;
      }
      if (!tree.isElementNode(child) || child.namespaceURI !== htmlSpec.NS.HTML) continue;
      const tag = child.tagName;
      if (DROP_SUBTREE.test(tag)) continue;
      if (tag === "img") {
        const alt = child.attrs.find((attribute) => attribute.name === "alt")?.value.trim();
        tree.insertText(target, alt ? `[${alt}]` : IMAGE_PLACEHOLDER);
        continue;
      }
      // Drop the wrapper of an unknown element but keep its readable children.
      let parent = target;
      if (ALLOWED_TAGS.has(tag)) {
        parent = tree.createElement(tag, htmlSpec.NS.HTML, allowedAttributes(child));
        tree.appendChild(target, parent);
      }
      if (!copy(child, parent, depth + 1)) return false;
    }
    return true;
  }

  if (!copy(body, output, 0) || !readable) return null;
  return (
    `<!doctype html><html><head><meta charset="utf-8">` +
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">` +
    `<base target="_blank"></head><body>${serialize(output)}</body></html>`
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
