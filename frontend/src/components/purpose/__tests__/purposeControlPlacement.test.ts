/**
 * Guard (owner report, rc.52): no list draws its own purpose control. The control lives in the
 * filter bar (`ListFilterBar`, `PurposeOnlyFilterBar`, the trips filter row, the dashboard's filter
 * panel); a page that renders it, or writes `?purpose=` itself, is a switch apart from the filters.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join, relative } from "path";

const SRC = join(__dirname, "..", "..", "..");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return name === "__tests__" ? [] : sources(p);
    return /\.tsx?$/.test(name) && !/\.test\./.test(name) ? [p] : [];
  });
}

const FILES = sources(SRC).map((p) => ({
  path: relative(SRC, p).split("\\").join("/"),
  text: readFileSync(p, "utf8"),
}));

/** The places that may render the control: each is a filter bar / filter panel. */
const FILTER_BARS = [
  "components/purpose/PurposeFilterControl.tsx",
  "components/table/ListFilterBar.tsx",
  "components/table/PurposeOnlyFilterBar.tsx",
  "components/Trips/TripsTab.tsx",
  "components/Dashboard/tabs/DomainFilterPanelBody.tsx",
];

describe("the purpose control sits in a filter bar", () => {
  it("is rendered only by a filter bar or filter panel, never by a page", () => {
    const users = FILES.filter((f) => /<PurposeFilterControl\b/.test(f.text)).map((f) => f.path);
    expect(users.filter((p) => !FILTER_BARS.includes(p))).toEqual([]);
  });

  it("no page writes the ?purpose= parameter itself", () => {
    const writers = FILES.filter((f) => /PURPOSE_FILTER_PARAM/.test(f.text)).map((f) => f.path);
    expect(
      writers.filter(
        (p) => !["lib/purposeFilter.ts", "components/purpose/PurposeFilterControl.tsx"].includes(p)
      )
    ).toEqual([]);
  });

  it("every logbook list page renders a filter bar", () => {
    const pages = FILES.filter((f) => /<LogbookTabs\b/.test(f.text));
    expect(pages.length).toBeGreaterThanOrEqual(9);
    const without = pages
      .filter((f) => !/<(ListFilterBar|FlightsFilterBar)\b/.test(f.text))
      .map((f) => f.path);
    expect(without).toEqual([]);
  });

  it("the standalone segment is gone", () => {
    expect(FILES.filter((f) => /PurposeSegment/.test(f.text)).map((f) => f.path)).toEqual([]);
  });
});
