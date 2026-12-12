import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("../../../hooks/useTranslation", () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: "de" } }),
}));
vi.mock("../../../hooks/useIsDemoAccount", () => ({ useIsDemoAccount: () => false }));
// The real field is a calendar widget; the row only needs its wire contract (value, onChange).
vi.mock("../../ui/DateField", () => ({
  default: (p: {
    id?: string;
    value: string;
    onChange?: (e: { target: { value: string } }) => void;
  }) => (
    <input
      id={p.id}
      aria-label="day"
      value={p.value}
      onChange={(e) => p.onChange?.({ target: { value: e.target.value } })}
    />
  ),
}));
const update = vi.hoisted(() => vi.fn());
vi.mock("../../../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api")>();
  return { ...actual, settingsApi: { ...actual.settingsApi, update } };
});
vi.unmock("../../../store/settingsStore");

import { useSuggestionSwitchesStore } from "../../../store/suggestionSwitchesStore";
import { resetWriteQueue } from "../../ui/settings/writeQueue";
import TripSuggestionNotBeforeRow from "../TripSuggestionNotBeforeRow";

const settle = async (): Promise<void> => {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 450));
  });
};

describe("TripSuggestionNotBeforeRow", () => {
  beforeEach(() => {
    update.mockReset().mockResolvedValue({});
    useSuggestionSwitchesStore.setState({ trips: true, tripNotBefore: null });
  });
  afterEach(() => {
    cleanup();
    act(() => resetWriteQueue());
  });

  it("saves the picked day as tripSuggestions.notBefore and the store keeps the confirmed one", async () => {
    render(<TripSuggestionNotBeforeRow />);
    fireEvent.change(screen.getByLabelText("day"), { target: { value: "2026-09-01" } });
    await settle();
    expect(update).toHaveBeenCalledWith({ tripSuggestions: { notBefore: "2026-09-01" } });
    expect(useSuggestionSwitchesStore.getState().tripNotBefore).toBe("2026-09-01");
  });

  it("clears the cut-off with null, not an empty string", async () => {
    useSuggestionSwitchesStore.setState({ tripNotBefore: "2026-09-01" });
    render(<TripSuggestionNotBeforeRow />);
    fireEvent.click(screen.getByRole("button", { name: "settingsRows:trips.vorab.clear" }));
    await settle();
    expect(update).toHaveBeenCalledWith({ tripSuggestions: { notBefore: null } });
    await waitFor(() => expect(useSuggestionSwitchesStore.getState().tripNotBefore).toBeNull());
  });

  it("a refused save stays visible on the row and the store keeps the confirmed day", async () => {
    update.mockRejectedValueOnce(new Error("Network Error"));
    render(<TripSuggestionNotBeforeRow />);
    fireEvent.change(screen.getByLabelText("day"), { target: { value: "2026-09-01" } });
    await settle();
    expect(screen.getByLabelText("day")).toHaveValue("2026-09-01");
    expect(useSuggestionSwitchesStore.getState().tripNotBefore).toBeNull();
    expect(
      screen
        .getAllByRole("alert")
        .some((a) => /settings:blocks.save.failed/.test(a.textContent ?? ""))
    ).toBe(true);
  });

  it("draws nothing while trip suggestions are switched off", () => {
    useSuggestionSwitchesStore.setState({ trips: false });
    const { container } = render(<TripSuggestionNotBeforeRow />);
    expect(container).toBeEmptyDOMElement();
  });

  it("reads the server's notBefore into the store, and keeps it when the field is absent", () => {
    const { noteRemote } = useSuggestionSwitchesStore.getState();
    noteRemote({ tripSuggestions: { notBefore: "2026-09-01" } });
    expect(useSuggestionSwitchesStore.getState().tripNotBefore).toBe("2026-09-01");
    noteRemote({ tripSuggestions: { enabled: true } });
    expect(useSuggestionSwitchesStore.getState().tripNotBefore).toBe("2026-09-01");
    noteRemote({ tripSuggestions: { notBefore: null } });
    expect(useSuggestionSwitchesStore.getState().tripNotBefore).toBeNull();
  });
});
