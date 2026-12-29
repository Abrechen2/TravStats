import * as cssSelect from "css-select";
import * as domutils from "domutils";
import type { ChildNode, Document, Element, ParentNode } from "domhandler";
import { parse, parseFragment } from "parse5";
import { adapter } from "parse5-htmlparser2-tree-adapter";

/**
 * What the booking templates need to read a mail: a browser-grade HTML5 parse (parse5, so unclosed tags
 * and implied `<tbody>` land where a browser puts them) plus CSS selection.
 *
 * It replaces cheerio, whose newest release (1.2.0) pins domutils 3 and parse5 7: both carry high
 * advisories a hostile mail can reach, and cheerio-select calls a function domutils 4 removed, so
 * the fixed versions cannot be forced underneath it.
 */
export type HtmlDocument = Document;
export type HtmlElement = Element;

export function parseHtmlDocument(html: string): HtmlDocument {
  // HTML document mode drops bare table cells and rows outside a table.
  // Mail templates may receive just that slice of the original message.
  const options = { treeAdapter: adapter };
  if (/^\s*<(?:tr|td|th|thead|tbody|tfoot|caption|colgroup|col)\b/i.test(html)) {
    return parseFragment(html, options) as unknown as Document;
  }
  return parse(html, options) as unknown as Document;
}

/** The first element `selector` matches, in document order; one walk, however deep the mail nests. */
export function selectFirst(selector: string, root: ParentNode): Element | null {
  const matches = cssSelect.compile<ChildNode | ParentNode, Element>(selector);
  return domutils.findOne((el) => matches(el as never), root.children as never) as Element | null;
}

export const textOf = (node: ChildNode): string => domutils.textContent(node as never);
