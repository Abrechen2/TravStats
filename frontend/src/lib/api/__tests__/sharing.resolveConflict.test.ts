import { afterEach, describe, expect, it, vi } from "vitest";

import { api } from "../client";
import { sharingApi } from "../sharing";

/** rc.52 Codex review: the answer is enveloped, so `alreadySettled` sits under `data`. */
describe("sharingApi.resolveConflict", () => {
  afterEach(() => vi.restoreAllMocks());

  it("reads alreadySettled from the {success, data} envelope", async () => {
    vi.spyOn(api, "post").mockResolvedValue({
      data: { success: true, data: { resolved: true, entryId: "e1", alreadySettled: true } },
    } as never);
    await expect(sharingApi.resolveConflict("n1", "mine")).resolves.toMatchObject({
      alreadySettled: true,
    });
  });
});
