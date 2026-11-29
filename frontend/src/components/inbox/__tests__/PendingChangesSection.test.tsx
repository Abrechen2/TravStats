import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import PendingChangesSection from "../PendingChangesSection";
import { sharingApi } from "../../../lib/api/sharing";
import type { PendingChange, PendingItem } from "../../../types/sharingPending";

/**
 * Held changes of a linked trip (owner, 2026-11-28): one card per trip and sender, a downgrade and
 * a delete start unticked, "Alle übernehmen" sends exactly the ticked changes, and a failure
 * stays visible on the card.
 */

vi.mock("../../../lib/api/sharing", () => ({
  sharingApi: { listPending: vi.fn(), decidePending: vi.fn() },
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

const change = (over: Partial<PendingChange>): PendingChange => ({
  id: "r1.gate",
  kind: "update",
  entityType: "flight",
  entryId: "f1",
  label: "TP571 FRA → LIS",
  field: "gate",
  here: { kind: "text", value: "A1" },
  there: { kind: "text", value: "B2" },
  exact: { here: "A1", there: "B2" },
  downgrade: false,
  conflict: false,
  reason: null,
  ...over,
});

const item: PendingItem = {
  id: "i1",
  tripId: "t1",
  tripName: "Florida 2009",
  actor: { id: "u-n", username: "norbert", displayName: "Norbert" },
  remoteActor: null,
  createdAt: "2026-11-28T10:00:00.000Z",
  updatedAt: "2026-11-28T10:05:00.000Z",
  decidedAt: null,
  applied: 0,
  rejected: 0,
  changes: [
    change({}),
    change({
      id: "r1.terminal",
      field: "terminal",
      here: { kind: "text", value: "1" },
      there: { kind: "empty" },
      downgrade: true,
    }),
    change({
      id: "r2",
      kind: "delete",
      field: null,
      here: null,
      there: null,
      exact: null,
      reason: "deleted",
      label: "Hotel",
    }),
  ],
};

describe("PendingChangesSection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.listPending.mockResolvedValue([item]);
    api.decidePending.mockResolvedValue({ decided: 1, skipped: 0, item: null });
  });

  const renderIt = (onCount = vi.fn()) => {
    render(
      <MemoryRouter>
        <PendingChangesSection onCount={onCount} />
      </MemoryRouter>
    );
    return onCount;
  };

  it("shows one item per trip and sender and counts it once", async () => {
    const onCount = renderIt();
    const card = await screen.findByTestId("share-pending-item");
    expect(within(card).getAllByTestId("share-pending-change")).toHaveLength(3);
    expect(onCount).toHaveBeenCalledWith(1);
  });

  it("a downgrade and a delete start unticked; apply sends exactly the ticked ones", async () => {
    renderIt();
    const boxes = await screen.findAllByRole("checkbox");
    expect(boxes.map((b) => (b as HTMLInputElement).checked)).toEqual([true, false, false]);
    await userEvent.click(
      screen.getByRole("button", { name: "sharing:inbox.pending.applyChosen" })
    );
    expect(api.decidePending).toHaveBeenCalledWith("i1", "apply", ["r1.gate"]);
  });

  it("reject all sends no ids", async () => {
    renderIt();
    await userEvent.click(
      await screen.findByRole("button", { name: "sharing:inbox.pending.rejectAll" })
    );
    expect(api.decidePending).toHaveBeenCalledWith("i1", "reject", undefined);
  });

  it("names a pending document by name, type and size, and says a quota refusal as itself", async () => {
    api.listPending.mockResolvedValue([
      {
        ...item,
        changes: [
          change({
            id: "d1",
            kind: "create",
            entityType: "document",
            entryId: null,
            label: "Rechnung.pdf",
            field: null,
            here: null,
            there: null,
            exact: null,
            document: { name: "Rechnung.pdf", format: "pdf", sizeBytes: 235_520 },
          }),
        ],
      },
    ]);
    api.decidePending.mockRejectedValueOnce(
      Object.assign(new Error("quota"), {
        isAxiosError: true,
        response: { status: 413, data: { error: "x", code: "SHARE_DOCUMENT_QUOTA" } },
      })
    );
    renderIt();
    const card = await screen.findByTestId("share-pending-item");
    expect(within(card).getByText(/sharing:sharedDocument\.label/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "sharing:inbox.pending.applyAll" }));
    expect(await within(card).findByRole("alert")).toHaveTextContent(
      "sharing:sharedDocument.errors.SHARE_DOCUMENT_QUOTA"
    );
  });

  it("a failed decision stays visible on the card", async () => {
    api.decidePending.mockRejectedValueOnce(new Error("boom"));
    renderIt();
    await userEvent.click(
      await screen.findByRole("button", { name: "sharing:inbox.pending.rejectAll" })
    );
    const card = await screen.findByTestId("share-pending-item");
    expect(await within(card).findByRole("alert")).toHaveTextContent(
      "sharing:inbox.pending.decideFailed"
    );
  });
});
