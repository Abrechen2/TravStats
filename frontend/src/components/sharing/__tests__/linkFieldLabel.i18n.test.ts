import { beforeAll, describe, expect, it } from "vitest";
import i18n, { loadLanguage } from "../../../i18n/config";
import { linkFieldLabel } from "../linkValues";

/**
 * Against the real translator (a key-echoing mock cannot see this): a plain fact has no group
 * label, and with `returnEmptyString: false` the empty default came back as the key itself —
 * the held-changes card and the link preview read "link.fieldGroups.gate" (UAT rc.52).
 */
const t = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);

describe("linkFieldLabel with the real resources", () => {
  beforeAll(async () => {
    await loadLanguage("de");
    await i18n.changeLanguage("de");
  });

  it("a plain fact falls back to its field label instead of the group key", () => {
    expect(linkFieldLabel("gate", t)).toBe("Gate");
  });

  it("a group keeps its own label", () => {
    expect(linkFieldLabel("geometry", t)).toBe("Linie");
  });
});
