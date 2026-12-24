import { describe, expect, it } from "vitest";

import de from "../resources/de/documents.json";
import en from "../resources/en/documents.json";

// WCAG 2.5.3 (axe `label-content-name-mismatch`): the accessible name of the
// travellers' edit button must contain its visible text. "Angaben von {{name}}
// bearbeiten" did not contain "Angaben bearbeiten", so the cruise detail page
// gained a third axe node and the a11y ratchet went red on main.
describe("travellers edit button accessible name", () => {
  for (const [locale, res] of [
    ["de", de],
    ["en", en],
  ] as const) {
    it(`${locale}: editLabel contains the visible text of the button`, () => {
      const label = res.travellers.editLabel.replace("{{name}}", "X").toLowerCase();
      expect(label).toContain(res.travellers.edit.toLowerCase());
    });
  }
});
