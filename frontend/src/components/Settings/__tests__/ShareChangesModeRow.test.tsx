import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { ShareChangesModeCard } from "../ShareChangesModeRow";
import { sharingApi } from "../../../lib/api/sharing";

/**
 * "Änderungen geteilter Reisen: erst bestätigen / sofort übernehmen" (owner, 2026-11-28): the
 * stored choice is shown, a switch is saved, and a failed save says so and shows the old value.
 */
vi.mock("../../../lib/api/sharing", () => ({
  sharingApi: { getChangesMode: vi.fn(), setChangesMode: vi.fn() },
}));
const reported = vi.fn();
vi.mock("../../../store/pageErrorStore", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  reportPageError: (message: string) => reported(message),
}));

const api = vi.mocked(sharingApi);

describe("ShareChangesModeCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getChangesMode.mockResolvedValue({ mode: "confirm", explicit: false });
    api.setChangesMode.mockResolvedValue(undefined);
  });

  it("shows the stored choice and saves a switch", async () => {
    render(<ShareChangesModeCard />);
    const confirm = await screen.findByRole("radio", {
      name: "sharing:settings.changesMode.confirm",
    });
    expect(confirm).toBeChecked();
    await userEvent.click(screen.getByRole("radio", { name: "sharing:settings.changesMode.auto" }));
    expect(api.setChangesMode).toHaveBeenCalledWith("auto");
  });

  it("a failed save is said and the old choice comes back", async () => {
    api.setChangesMode.mockRejectedValueOnce(new Error("boom"));
    render(<ShareChangesModeCard />);
    await userEvent.click(
      await screen.findByRole("radio", { name: "sharing:settings.changesMode.auto" })
    );
    expect(reported).toHaveBeenCalledWith("sharing:settings.changesMode.saveFailed");
    expect(
      screen.getByRole("radio", { name: "sharing:settings.changesMode.confirm" })
    ).toBeChecked();
  });
});
