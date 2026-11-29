import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import TripsTab from "../TripsTab";
import { useSettingsStore } from "../../../store/settingsStore";
import { purposeApi } from "../../../lib/api/purpose";
import type { Trip } from "../../../types";

vi.unmock("../../../store/settingsStore");
vi.mock("../../../lib/api/purpose", () => ({
  purposeApi: { usage: vi.fn(), catalogue: vi.fn() },
}));
vi.mock("../../../lib/api", () => ({
  tripsApi: { detect: vi.fn().mockResolvedValue({ proposed: [] }) },
}));
vi.mock("../../../store/toastStore", () => ({
  useToastStore: (selector: (s: { addToast: () => void }) => unknown) =>
    selector({ addToast: vi.fn() }),
}));
vi.mock("../DetectTripsBanner", () => ({ default: () => null }));
vi.mock("../../../hooks/useTripPlaceCounts", () => ({
  useTripPlaceCounts: () => ({ counts: new Map(), failed: false, reload: vi.fn() }),
}));

const trips = [
  { id: "a", name: "Portugal", status: "completed", countries: [], tags: [], companions: [] },
] as unknown as Trip[];
const filters = { q: "", status: "all", category: "all" } as const;

function Where(): JSX.Element {
  return <span data-testid="where">{useLocation().search}</span>;
}

const renderTab = (url: string, list: Trip[] = trips) =>
  render(
    <MemoryRouter initialEntries={[url]}>
      <TripsTab trips={list} filters={filters} onFiltersChange={vi.fn()} onTripsChange={vi.fn()} />
      <Where />
    </MemoryRouter>
  );

describe("TripsTab — purpose filter", () => {
  beforeEach(() => {
    useSettingsStore.setState({ enabledDomains: ["flight"] });
    window.localStorage.clear();
    vi.mocked(purposeApi.usage).mockResolvedValue({});
  });

  it("sits in the filter row with the status pills and the search, even on a short list", () => {
    renderTab("/trips?purpose=business");
    const control = screen.getByTestId("purpose-filter-button");
    expect(control.closest("[data-testid=purpose-filter]")).not.toBeNull();
    const row = screen.getByTestId("purpose-filter").parentElement;
    expect(row?.contains(screen.getByPlaceholderText("trips:filterBar.search"))).toBe(true);
  });

  it("'Alle' is the reset: it takes the purpose out of the URL", async () => {
    renderTab("/trips?purpose=business%2Cunknown");
    await userEvent.click(screen.getByRole("button", { name: /trips:filterBar.allStatuses/ }));
    expect(screen.getByTestId("where")).not.toHaveTextContent("purpose=");
  });

  it("a purpose with no trips says so instead of 'no trips yet'", () => {
    renderTab("/trips?purpose=business", []);
    expect(screen.queryByText("trips:noTrips")).toBeNull();
    expect(screen.getByTestId("purpose-filter-button")).toBeInTheDocument();
  });
});
