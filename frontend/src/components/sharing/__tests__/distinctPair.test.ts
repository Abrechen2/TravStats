import { describe, expect, it } from "vitest";

import { distinctPair, formatShareValue } from "../noticeValues";
import type { ShareDisplayValue } from "../../../types/sharing";

const t = (key: string) => key;
const fmt = (v: ShareDisplayValue, exact: boolean) => formatShareValue(v, "de", t, exact);

/** rc.52: two coordinates 30 m apart read the same on the conflict card. */
describe("distinctPair", () => {
  it("shows two values that round alike unrounded", () => {
    const here: ShareDisplayValue = { kind: "number", value: 38.89756 };
    const there: ShareDisplayValue = { kind: "number", value: 38.89775 };
    expect(fmt(here, false)).toBe(fmt(there, false));
    const [a, b] = distinctPair(here, there, fmt);
    expect(a).not.toBe(b);
    expect(a).toBe("38,89756");
  });

  it("keeps the rounded form where it already tells them apart", () => {
    const [a, b] = distinctPair(
      { kind: "number", value: 1.5 } as ShareDisplayValue,
      { kind: "number", value: 2.25 } as ShareDisplayValue,
      fmt
    );
    expect([a, b]).toEqual(["1,5", "2,25"]);
  });
});
