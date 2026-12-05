import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import TripRecutDialog from "../TripRecutDialog";
import TripDayBadge from "../TripDayBadge";
import type { RecutPreview } from "../../../lib/api/tripRecut";

const preview = vi.fn();
const apply = vi.fn();
const undo = vi.fn();
vi.mock("../../../lib/api/tripRecut", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/api/tripRecut")>()),
  tripRecutApi: {
    preview: (...a: unknown[]) => preview(...a),
    apply: (...a: unknown[]) => apply(...a),
    undo: (...a: unknown[]) => undo(...a),
  },
}));

const diff: RecutPreview = {
  changed: 1,
  fingerprint: "fp1",
  dawarichUtcRows: 3,
  dates: [
    {
      date: "2026-11-30",
      oldWindows: [
        { fromAt: "2026-11-29T23:00:00Z", untilAt: "2026-11-30T23:00:00Z", zone: "Europe/Berlin" },
      ],
      newWindows: [
        {
          fromAt: "2026-11-30T04:00:00Z",
          untilAt: "2026-12-01T04:00:00Z",
          zone: "America/Puerto_Rico",
        },
      ],
      stops: { old: 2, new: 3 },
    },
  ],
};

const httpError = (status: number, code?: string) => ({
  response: { status, data: { code, error: "Preview is stale, please retry" } },
});

const renderDialog = () => {
  const onChanged = vi.fn();
  render(<TripRecutDialog tripId="t1" onClose={vi.fn()} onChanged={onChanged} />);
  return onChanged;
};

describe("TripRecutDialog", () => {
  beforeEach(() => vi.clearAllMocks());

  it("shows the diff with the Dawarich UTC note and applies against the fingerprint it read", async () => {
    preview.mockResolvedValue(diff);
    apply.mockResolvedValue({ changed: 1 });
    const onChanged = renderDialog();

    expect(await screen.findByTestId("recut-row-2026-11-30")).toBeTruthy();
    expect(screen.getByTestId("recut-dawarich-note")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "trips:recut.apply" }));

    await waitFor(() => expect(apply).toHaveBeenCalledWith("t1", "fp1"));
    expect(await screen.findByTestId("recut-applied")).toBeTruthy();
    expect(onChanged).toHaveBeenCalled();
    // After applying, undo is offered.
    expect(screen.getByRole("button", { name: "trips:recut.undo" })).toBeTruthy();
  });

  it("answers a stale preview (409) with its own sentence and a fresh look, never the server's English", async () => {
    preview.mockResolvedValueOnce(diff).mockResolvedValueOnce({ ...diff, fingerprint: "fp2" });
    apply.mockRejectedValue(httpError(409, "RECUT_STALE"));
    renderDialog();

    await userEvent.click(await screen.findByRole("button", { name: "trips:recut.apply" }));
    const error = await screen.findByTestId("recut-error");
    expect(error.textContent).toBe("trips:recut.errors.stale");
    expect(error.textContent).not.toContain("Preview is stale");

    await userEvent.click(screen.getByRole("button", { name: "trips:recut.lookAgain" }));
    await waitFor(() => expect(preview).toHaveBeenCalledTimes(2));
    expect(await screen.findByTestId("recut-row-2026-11-30")).toBeTruthy();
    expect(screen.queryByTestId("recut-error")).toBeNull();
  });

  it("says so for an empty preview and offers no apply", async () => {
    preview.mockResolvedValue({ changed: 0, fingerprint: "fp0", dates: [] });
    renderDialog();

    expect(await screen.findByTestId("recut-empty")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "trips:recut.apply" })).toBeNull();
  });

  it("shows a failed preview as a sentence, with a retry", async () => {
    preview.mockRejectedValue({ request: {} });
    renderDialog();
    expect((await screen.findByTestId("recut-error")).textContent).toBe(
      "trips:recut.errors.network"
    );
    expect(screen.getByRole("button", { name: "trips:recut.retry" })).toBeTruthy();
  });

  it("undoes an applied re-cut and reports a failed undo visibly", async () => {
    preview.mockResolvedValue(diff);
    apply.mockResolvedValue({ changed: 1 });
    undo.mockRejectedValueOnce(httpError(500)).mockResolvedValueOnce(undefined);
    renderDialog();

    await userEvent.click(await screen.findByRole("button", { name: "trips:recut.apply" }));
    await userEvent.click(await screen.findByRole("button", { name: "trips:recut.undo" }));
    expect((await screen.findByTestId("recut-error")).textContent).toBe(
      "trips:recut.errors.generic"
    );
    await userEvent.click(screen.getByRole("button", { name: "trips:recut.undo" }));
    expect(await screen.findByTestId("recut-undone")).toBeTruthy();
  });
});

describe("TripDayBadge", () => {
  it("renders 'Tag N von M' from the trip's travel day and nothing without it", () => {
    const { rerender } = render(
      <TripDayBadge trip={{ travelDay: { n: 3, m: 9, today: "2026-12-03", zone: "Asia/Tokyo" } }} />
    );
    expect(screen.getByTestId("trip-travel-day").textContent).toBe("trips:travelDay.dayOf");
    rerender(<TripDayBadge trip={{ travelDay: null }} />);
    expect(screen.queryByTestId("trip-travel-day")).toBeNull();
    rerender(<TripDayBadge trip={{}} />);
    expect(screen.queryByTestId("trip-travel-day")).toBeNull();
  });
});

describe("TripRecutDialog undo after reopening", () => {
  it("offers no undo on an empty preview of a trip that was never re-cut", async () => {
    preview.mockResolvedValue({ changed: 0, fingerprint: "fp0", dates: [] });
    render(<TripRecutDialog tripId="t1" onClose={vi.fn()} onChanged={vi.fn()} />);
    expect(await screen.findByTestId("recut-empty")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "trips:recut.undo" })).toBeNull();
  });

  it("offers undo when the server says the trip carries a re-cut, so it can be taken back later", async () => {
    preview.mockResolvedValue({ changed: 0, fingerprint: "fp0", dates: [] });
    undo.mockResolvedValue(undefined);
    render(<TripRecutDialog tripId="t1" alreadyRecut onClose={vi.fn()} onChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "trips:recut.undo" }));
    expect(await screen.findByTestId("recut-undone")).toBeTruthy();
  });

  it("says there is nothing to undo when the server finds no re-cut", async () => {
    preview.mockResolvedValue({ changed: 0, fingerprint: "fp0", dates: [] });
    undo.mockRejectedValue({ response: { status: 404, data: {} } });
    render(<TripRecutDialog tripId="t1" alreadyRecut onClose={vi.fn()} onChanged={vi.fn()} />);
    await userEvent.click(await screen.findByRole("button", { name: "trips:recut.undo" }));
    expect((await screen.findByTestId("recut-error")).textContent).toBe(
      "trips:recut.errors.nothingToUndo"
    );
  });
});
