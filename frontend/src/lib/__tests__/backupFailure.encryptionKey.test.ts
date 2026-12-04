import { describe, expect, it } from "vitest";

import { backupRowFailureKey } from "../backupFailure";

describe("a backup that could not be encrypted", () => {
  it("names the unreadable recovery key on the failed row instead of the generic failure", () => {
    expect(backupRowFailureKey("BACKUP_ENCRYPTION_KEY_MISSING")).toBe(
      "admin:backup.failure.BACKUP_ENCRYPTION_KEY_MISSING"
    );
  });
});
