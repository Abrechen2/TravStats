import { describe, it, expect, vi } from "vitest";
import { render, fireEvent, screen, waitFor } from "@testing-library/react";
import TripModal from "../TripModal";
import type { Trip } from "../../../types";

// "Deckblatt vorschlagen" left the trip page's head for the edit dialog, at the cover field.
vi.mock("../../../hooks/useTranslation", () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: "de" } }),
}));
vi.mock("../../CompanionPicker", () => ({ default: () => null }));
vi.mock("@/hooks/useTagSuggestions", () => ({ useTagSuggestions: () => [] }));
vi.mock("@/hooks/useTripEntrySuggestions", () => ({
  useTripEntrySuggestions: () => ({ origins: [], destinations: [] }),
}));
const getById = vi.hoisted(() => vi.fn());
vi.mock("../../../lib/api", () => ({ tripsApi: { getById } }));
vi.mock("../CoverSuggestDialog", () => ({
  default: ({ onChosen }: { onChosen: () => void }) => (
    <button onClick={onChosen}>cover-dialog</button>
  ),
}));

const trip = {
  id: "t1",
  userId: "u1",
  name: "Sommer",
  color: "#818cf8",
  tags: [],
  companions: [],
  createdAt: "2025-01-01T00:00:00.000Z",
} as unknown as Trip;

describe("TripModal — the cover suggestion", () => {
  it("offers 'Deckblatt vorschlagen' at the cover field of an existing trip and keeps typed edits on a pick", async () => {
    getById.mockResolvedValue({ ...trip, coverImageUrl: "/api/v1/trips/t1/photos/p/file" });
    const onSaved = vi.fn();
    render(<TripModal trip={trip} onClose={vi.fn()} onSaved={onSaved} />);
    fireEvent.click(screen.getByText("trips:modalTabs.appearance"));
    fireEvent.click(screen.getByTestId("cover-suggest-prompt"));
    fireEvent.click(screen.getByText("cover-dialog"));
    await waitFor(() => expect(getById).toHaveBeenCalledWith("t1"));
    // The dialog stays open: closing it would discard the other fields.
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByTestId("cover-suggest-prompt")).toBeInTheDocument();
  });

  it("has no suggestion on a trip that does not exist yet (it needs an id to read photos for)", () => {
    render(<TripModal trip={null} onClose={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.click(screen.getByText("trips:modalTabs.appearance"));
    expect(screen.queryByTestId("cover-suggest-prompt")).toBeNull();
  });
});
