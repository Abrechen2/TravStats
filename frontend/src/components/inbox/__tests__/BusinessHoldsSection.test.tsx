import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import BusinessHoldsSection from "../BusinessHoldsSection";
import { sharingApi } from "../../../lib/api/sharing";
import type { BusinessHoldTrip } from "../../../types/sharingBusiness";

/**
 * Business visits held back from a linked trip (owner, 2026-12-04): one card per trip whose heading
 * names counts only, Teilen / Privat lassen per visit, and a failure stays on the card.
 */

vi.mock("../../../lib/api/sharing", () => ({
  sharingApi: {
    listBusinessHolds: vi.fn(),
    decideBusinessHolds: vi.fn(),
    setBusinessMode: vi.fn(),
  },
}));
const addToast = vi.fn();
vi.mock("../../../store/pageErrorStore", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  reportPageError: (message: string) => addToast("error", message),
}));
vi.mock("../../../store/toastStore", () => ({
  useToastStore: (selector: (s: { addToast: typeof addToast }) => unknown) =>
    selector({ addToast }),
}));

const api = vi.mocked(sharingApi);

const trip: BusinessHoldTrip = {
  tripId: "t1",
  tripName: "Messe Frankfurt",
  mode: "ask",
  count: 2,
  updatedAt: "2026-12-04T10:00:00.000Z",
  entries: [
    {
      id: "h1",
      placeVisitId: "v1",
      kind: "create",
      placeName: "Kunde A",
      times: { visitedAt: null },
    },
    {
      id: "h2",
      placeVisitId: "v2",
      kind: "update",
      placeName: "Kunde B",
      times: { visitedAt: null },
    },
  ],
};

const renderIt = (onCount = vi.fn()) =>
  render(
    <MemoryRouter>
      <BusinessHoldsSection onCount={onCount} />
    </MemoryRouter>
  );

describe("BusinessHoldsSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.listBusinessHolds.mockResolvedValue([trip]);
  });

  it("shows one card per trip with a count-only heading, and counts trips for the badge", async () => {
    const onCount = vi.fn();
    renderIt(onCount);
    const heading = await screen.findByText(/sharing:inbox\.business\.head/);
    expect(heading.textContent).not.toContain("Kunde");
    const card = screen.getByTestId("share-business-trip");
    expect(within(card).getAllByTestId("share-business-entry")).toHaveLength(2);
    expect(onCount).toHaveBeenLastCalledWith(1);
  });

  it("'Teilen' sends exactly that visit, 'Privat lassen' the other", async () => {
    api.decideBusinessHolds.mockResolvedValue(1);
    renderIt();
    const [first, second] = await screen.findAllByTestId("share-business-entry");
    await userEvent.click(
      within(first).getByRole("button", { name: "sharing:inbox.business.release" })
    );
    expect(api.decideBusinessHolds).toHaveBeenCalledWith(["h1"], "release");
    await userEvent.click(
      within(second).getByRole("button", { name: "sharing:inbox.business.keepPrivate" })
    );
    expect(api.decideBusinessHolds).toHaveBeenLastCalledWith(["h2"], "keep-private");
  });

  it("keeps a failed answer visible on the card", async () => {
    api.decideBusinessHolds.mockRejectedValue(new Error("boom"));
    renderIt();
    await screen.findAllByRole("button", { name: "sharing:inbox.business.release" });
    const [first] = await screen.findAllByTestId("share-business-entry");
    await userEvent.click(
      within(first).getByRole("button", { name: "sharing:inbox.business.release" })
    );
    expect(await screen.findByText(/sharing:inbox\.business\.decideFailed/)).toBeTruthy();
  });

  it("stores the trip's choice", async () => {
    api.setBusinessMode.mockResolvedValue();
    renderIt();
    await userEvent.selectOptions(await screen.findByTestId("share-business-mode"), "never");
    expect(api.setBusinessMode).toHaveBeenCalledWith("t1", "never");
  });
});
