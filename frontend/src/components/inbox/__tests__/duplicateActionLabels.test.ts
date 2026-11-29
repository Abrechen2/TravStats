import { describe, expect, it } from "vitest";

import de from "../../../i18n/resources/de/sharing.json";
import en from "../../../i18n/resources/en/sharing.json";

/** rc.52: the web inbox's possibleDuplicate actions read as the Companion's do. */
describe("possibleDuplicate action labels match the app", () => {
  it("reads Zusammenführen / Beide behalten (EN Merge / Keep both)", () => {
    expect(de.inbox.notices.duplicateLink).toBe("Zusammenführen");
    expect(de.inbox.notices.duplicateKeep).toBe("Beide behalten");
    expect(en.inbox.notices.duplicateLink).toBe("Merge");
    expect(en.inbox.notices.duplicateKeep).toBe("Keep both");
  });
});
