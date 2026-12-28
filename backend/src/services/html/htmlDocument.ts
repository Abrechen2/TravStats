import * as cssSelect from "css-select";
import * as domutils from "domutils";
import { type ChildNode, type Document, Element, type ParentNode, Text } from "domhandler";
import { parse } from "parse5";
import { adapter } from "parse5-htmlparser2-tree-adapter";

/**
 * The few DOM steps the mail readers need: a browser-grade HTML5 parse (parse5, so unclosed tags
 * and implied `<tbody>` land where a browser puts them) plus CSS selection.
 *
 * It replaces cheerio, whose newest release (1.2.0) pins domutils 3 and parse5 7: both carry high
 * advisories a hostile mail can reach, and cheerio-select calls a function domutils 4 removed, so
 * the fixed versions cannot be forced underneath it.
 */
export type HtmlDocument = Document;
export type HtmlElement = Element;

export function parseHtmlDocument(html: string): HtmlDocument {
  return parse(html, { treeAdapter: adapter }) as unknown as Document;
}

/** The first element `selector` matches, in document order; one walk, however deep the mail nests. */
export function selectFirst(selector: string, root: ParentNode): Element | null {
  const matches = cssSelect.compile<ChildNode | ParentNode, Element>(selector);
  return domutils.findOne((el) => matches(el as never), root.children as never) as Element | null;
}

export const textOf = (node: ChildNode): string => domutils.textContent(node as never);
export const removeNode = (node: ChildNode): void => domutils.removeElement(node as never);
/** Letters stay letters: only markup characters and the hard space are written as entities. */
export const innerHtmlOf = (node: ParentNode): string =>
  domutils.getInnerHTML(node as never, { encodeEntities: "utf8" });
/** Every element below `root` in document order; a plain walk, so depth costs nothing extra. */
export const elementsBelow = (root: ParentNode): Element[] =>
  domutils.findAll(() => true, root.children as never) as Element[];

/** Puts `replacements` where `node` was, in order, and detaches `node`. */
export function replaceNode(node: ChildNode, replacements: readonly ChildNode[]): void {
  for (const replacement of replacements) domutils.prepend(node as never, replacement as never);
  domutils.removeElement(node as never);
}

export const createSpan = (text: string): Element => new Element("span", {}, [new Text(text)]);
