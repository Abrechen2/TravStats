import { describe, expect, it } from "@jest/globals";

import { rewriteCompanionNames } from "../nameRewrite";

describe("rewriteCompanionNames", () => {
  const from = new Set(["herber"]);

  it("replaces every spelling of the person and keeps the order", () => {
    expect(rewriteCompanionNames(["Ben", "HERBER", "Carl"], from, "Herbert")).toEqual([
      "Ben",
      "Herbert",
      "Carl",
    ]);
  });

  it("keeps the merged person once, where they were listed first", () => {
    expect(rewriteCompanionNames(["Herbert", "Ben", "Herber"], from, "Herbert")).toEqual([
      "Herbert",
      "Ben",
    ]);
    expect(rewriteCompanionNames(["Herber", "Ben", "herbert"], from, "Herbert")).toEqual([
      "Herbert",
      "Ben",
    ]);
  });

  it("answers null for a list that does not name the person — that row is not written", () => {
    expect(rewriteCompanionNames(["Ben", "Carl"], from, "Herbert")).toBeNull();
    expect(rewriteCompanionNames([], from, "Herbert")).toBeNull();
  });

  it("leaves other people's duplicates alone", () => {
    expect(rewriteCompanionNames(["Ben", "ben", "Herber"], from, "Herbert")).toEqual([
      "Ben",
      "ben",
      "Herbert",
    ]);
  });

  it("is no change when the new spelling is the one already there", () => {
    expect(rewriteCompanionNames(["Herbert"], new Set(["herbert"]), "Herbert")).toBeNull();
    expect(rewriteCompanionNames(["herbert"], new Set(["herbert"]), "Herbert")).toEqual([
      "Herbert",
    ]);
  });
});
