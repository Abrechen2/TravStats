import { sanitizeMailHtml } from "../../mailIntake/results/mailView";
import { parseHtmlDocument, selectFirst, textOf } from "../htmlDocument";

const DEEP = 50_000;
/** Far above a linear walk (about 0.3 s), far below the quadratic one it replaced (46 s). */
const DEEP_LIMIT_MS = 10_000;

describe("htmlDocument", () => {
  it("parses like a browser: unclosed tags and an implied tbody", () => {
    const doc = parseHtmlDocument('<p>a<p>b<table><tr><td class="total">12 €');
    expect(textOf(selectFirst("table > tbody > tr > td.total", doc)!)).toBe("12 €");
  });

  it.each(["<tr><td class=flight>LH123</td></tr>", "<td class=flight>LH123</td>"])(
    "keeps cells in a standalone mail fragment: %s",
    (fragment) => {
      const row = parseHtmlDocument(fragment);
      expect(textOf(selectFirst(".flight", row)!)).toBe("LH123");
    }
  );

  it("answers the first match in document order for a selector list", () => {
    const doc = parseHtmlDocument('<i data-arr-iata="x">one</i><b class="arr-iata">two</b>');
    expect(textOf(selectFirst(".arr-iata, [data-arr-iata]", doc)!)).toBe("one");
    expect(selectFirst(".missing", doc)).toBeNull();
  });

  it("neither overflows nor stalls on a mail nested 50,000 levels deep", () => {
    const started = Date.now();
    const doc = parseHtmlDocument("<div>".repeat(DEEP) + '<b class="total">12</b>');
    expect(textOf(selectFirst(".total", doc)!)).toBe("12");
    // The mail view falls back to the plain text at this depth.
    expect(sanitizeMailHtml("<div>".repeat(DEEP) + "x")).toBeNull();
    expect(Date.now() - started).toBeLessThan(DEEP_LIMIT_MS);
  });

  it("unwraps unknown tags, keeps letters readable, drops script-like ones and unsafe links", () => {
    const out = sanitizeMailHtml(
      '<custom onclick="x"><b>Zürich 👋 &lt;b&gt;</b></custom><svg><a href="x">gone</a></svg><a href="javascript:alert(1)">link</a><img alt="Logo">'
    )!;
    expect(out).toContain(
      '<b>Zürich 👋 &lt;b&gt;</b><a rel="noreferrer noopener" target="_blank">link</a>[Logo]'
    );
    expect(out).not.toMatch(/javascript:|onclick|gone|<img/);
  });
});
