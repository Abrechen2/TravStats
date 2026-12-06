import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

/**
 * The inline forms of a list page (forgejo#246, #247, #249). Every refusal
 * here was a toast that vanished — a reorder that did not stick, a rename that
 * did not happen — and an empty name closed the editor without a word. The
 * rename could only be cancelled with Escape, which an iPad does not have.
 */

const getPlaceList = vi.fn();
const updatePlaceList = vi.fn();
const reorderPlaceList = vi.fn();

vi.mock("../../lib/api/placeLists", () => ({
  getPlaceList: (...a: unknown[]) => getPlaceList(...a),
  updatePlaceList: (...a: unknown[]) => updatePlaceList(...a),
  reorderPlaceList: (...a: unknown[]) => reorderPlaceList(...a),
  addPlaceToList: vi.fn(),
  removePlaceFromList: vi.fn(),
  deletePlaceList: vi.fn(),
}));
vi.mock("../../lib/api/places", () => ({ listPlaces: vi.fn(async () => []) }));
const toasts = vi.hoisted(() => ({ addToast: vi.fn() }));
vi.mock("../../store/toastStore", () => ({
  useToastStore: (selector: (s: { addToast: (...a: unknown[]) => void }) => unknown) =>
    selector({ addToast: toasts.addToast }),
}));
vi.mock("../../hooks/useTranslation", async () => {
  const { germanUseTranslationNs } = await import("../../__tests__/helpers/germanT");
  return { useTranslation: germanUseTranslationNs };
});
vi.mock("../../hooks/usePlacesVisible", () => ({ usePlacesAccess: () => "allowed" }));
vi.mock("../../components/NavigationBar", () => ({ default: () => <div /> }));
// The emoji picker behind the label fields cannot load in a symlinked worktree
// and is not what this file is about.
vi.mock("../../components/places/PlaceListLabelFields", () => ({
  PlaceListLabelFields: () => null,
  hasSymbol: (v: string) => v.trim().length > 0,
}));

import PlaceListDetailPage from "../PlaceListDetailPage";
vi.mock("../../components/places/smartList/SmartListPanel", () => ({ default: () => null }));
vi.mock("../../components/places/listTable/PlaceListTable", async () => ({
  default: (await import("./helpers/placeListTableStub")).default,
}));
vi.mock("../../components/table/PurposeOnlyFilterBar", () => ({ default: () => null }));

const place = (id: string, name: string) => ({
  id,
  name,
  category: "landmark",
  city: null,
  country: null,
  visited: false,
});

const LIST = {
  id: "l1",
  name: "Rom",
  color: "#f0a947",
  icon: null,
  curatedKey: null,
  labelMode: "name",
  sortIdx: 0,
  description: null,
  placeCount: 2,
  visitedCount: 0,
  countryCount: 1,
  createdAt: "",
  updatedAt: "",
  entries: [
    { id: "e1", placeId: "a", sortIdx: 0, place: place("a", "Pantheon") },
    { id: "e2", placeId: "b", sortIdx: 1, place: place("b", "Trevi") },
  ],
};

function renderPage(): void {
  render(
    <MemoryRouter initialEntries={["/places/lists/l1"]}>
      <Routes>
        <Route path="/places/lists/:id" element={<PlaceListDetailPage />} />
      </Routes>
    </MemoryRouter>
  );
}

const network = { isAxiosError: true, message: "Network Error" };

describe("PlaceListDetailPage — inline forms", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getPlaceList.mockResolvedValue(LIST);
  });

  it("refuses an empty name at the field instead of closing silently", async () => {
    renderPage();
    fireEvent.click(await screen.findByTestId("place-list-more"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Bearbeiten" }));
    const input = screen.getByRole("textbox", { name: "Name" });
    fireEvent.change(input, { target: { value: "  " } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));

    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription("Eine Liste braucht einen Namen.");
    expect(updatePlaceList).not.toHaveBeenCalled();
  });

  it("says a refused rename at the field and keeps the typed name", async () => {
    updatePlaceList.mockRejectedValue(network);
    renderPage();
    fireEvent.click(await screen.findByTestId("place-list-more"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Bearbeiten" }));
    const input = screen.getByRole("textbox", { name: "Name" });
    fireEvent.change(input, { target: { value: "Rom 2027" } });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));

    await waitFor(() => expect(input).toHaveAttribute("aria-invalid", "true"));
    expect(input).toHaveValue("Rom 2027");
    expect(toasts.addToast).not.toHaveBeenCalled();
  });

  it("can cancel the rename by touch, not only with Escape", async () => {
    renderPage();
    fireEvent.click(await screen.findByTestId("place-list-more"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Bearbeiten" }));
    fireEvent.click(screen.getByRole("button", { name: "Abbrechen" }));
    expect(screen.queryByRole("textbox", { name: "Name" })).not.toBeInTheDocument();
  });

  it("keeps a refused reorder on the page and sends the same order again on retry", async () => {
    reorderPlaceList.mockRejectedValueOnce(network).mockResolvedValueOnce({
      ...LIST,
      entries: [LIST.entries[1], LIST.entries[0]],
    });
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "„Trevi“ nach oben schieben" }));

    const banner = await screen.findByRole("alert");
    expect(banner).toHaveTextContent("Der Server ist nicht erreichbar");
    expect(toasts.addToast).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Erneut versuchen" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(reorderPlaceList).toHaveBeenNthCalledWith(1, "l1", ["b", "a"]);
    expect(reorderPlaceList).toHaveBeenNthCalledWith(2, "l1", ["b", "a"]);
  });

  it("keeps common actions visible and reveals appearance and export through More", async () => {
    renderPage();
    await screen.findByTestId("place-list-more");
    // PageTransition fades the page in from opacity 0, and toBeVisible reads opacity: asserted at
    // once, the verdict depends on whether the fade's first frame has run yet.
    await waitFor(() => expect(screen.getByLabelText("Ort hinzufügen")).toBeVisible());
    expect(screen.queryByText("Datei laden")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Bearbeiten" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "#f0a947" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("place-list-more"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Farbe und Kartensymbol" }));
    expect(
      screen.getAllByRole("button").some((button) => button.hasAttribute("aria-pressed"))
    ).toBe(true);
    fireEvent.click(screen.getByTestId("place-list-more"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Datei laden" }));
    await waitFor(() => expect(screen.getByTestId("place-list-export")).toBeVisible());
  });

  // UAT rc.45 retest D24: deleting a list sits last and red in the ⋯ menu, not as a red button.
  it("offers 'Liste löschen' only in the ⋯ menu, last, and asks before deleting", async () => {
    renderPage();
    await screen.findByTestId("place-list-more");
    expect(screen.queryByRole("button", { name: "Liste löschen" })).toBeNull();
    fireEvent.click(screen.getByTestId("place-list-more"));
    const items = await screen.findAllByRole("menuitem");
    expect(items[items.length - 1]).toHaveTextContent("Liste löschen");
    fireEvent.click(items[items.length - 1]);
    expect(await screen.findByText("Liste löschen?")).toBeInTheDocument();
  });
});
