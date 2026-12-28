import { sanitizeMailHtml } from "../../mailIntake/results/mailView";
import { innerHtmlOf, parseHtmlDocument, selectFirst, textOf } from "../htmlDocument";

const DEEP = 50_000;
/** Far above a linear walk (about 0.3 s), far below the quadratic one it replaced (46 s). */
const DEEP_LIMIT_MS = 10_000;

describe("htmlDocument", () => {
  it("parses like a browser: unclosed tags and an implied tbody", () => {
    const doc = parseHtmlDocument('<p>a<p>b<table><tr><td class="total">12 €');
    expect(textOf(selectFirst("table > tbody > tr > td.total", doc)!)).toBe("12 €");
  });

  it("answers the first match in document order for a selector list", () => {
    const doc = parseHtmlDocument('<i data-arr-iata="x">one</i><b class="arr-iata">two</b>');
    expect(textOf(selectFirst(".arr-iata, [data-arr-iata]", doc)!)).toBe("one");
    expect(selectFirst(".missing", doc)).toBeNull();
  });

  it("keeps letters and emoji readable and escapes only markup", () => {
    const body = selectFirst("body", parseHtmlDocument("<p>Zürich 👋 &lt;b&gt; &amp;</p>"))!;
    expect(innerHtmlOf(body)).toBe("<p>Zürich 👋 &lt;b&gt; &amp;</p>");
  });

  it("neither overflows nor stalls on a mail nested 50,000 levels deep", () => {
    const started = Date.now();
    expect(sanitizeMailHtml("<div>".repeat(DEEP) + "x")).toContain("x");
    expect(Date.now() - started).toBeLessThan(DEEP_LIMIT_MS);
  });

  it("unwraps unknown tags, drops script-like ones and unsafe links", () => {
    const out = sanitizeMailHtml(
      '<custom onclick="x"><b>keep</b></custom><svg><a href="x">gone</a></svg><a href="javascript:alert(1)">link</a><img alt="Logo">'
    )!;
    expect(out).toContain(
      '<b>keep</b><a rel="noreferrer noopener" target="_blank">link</a><span>[Logo]</span>'
    );
    expect(out).not.toMatch(/javascript:|onclick|gone|<img/);
  });
});
