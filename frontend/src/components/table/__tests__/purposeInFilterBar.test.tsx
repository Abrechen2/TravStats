/**
 * The purpose ("Zweck") is ONE filter inside the list's filter bar — not a switch or sort above the
 * list (owner report, rc.52: on the places list it sat apart from the filters).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import ListFilterBar from "../ListFilterBar";
import ListEmptyState from "../ListEmptyState";
import PurposeOnlyFilterBar from "../PurposeOnlyFilterBar";
import { purposeApi } from "../../../lib/api/purpose";

vi.mock("../../../lib/api/purpose", () => ({
  purposeApi: { usage: vi.fn(), catalogue: vi.fn() },
}));

function Where(): JSX.Element {
  const l = useLocation();
  return <p data-testid="where">{`${l.pathname}${l.search}`}</p>;
}

const bar = (onReset = vi.fn()) => (
  <ListFilterBar
    search={{ value: "", onChange: vi.fn(), placeholder: "Suchen…" }}
    hasActiveFilter={false}
    onReset={onReset}
    resultLabel="3 Einträge"
  />
);

const at = (path: string, node = bar()) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      {node}
      <Where />
    </MemoryRouter>
  );

beforeEach(() => vi.mocked(purposeApi.usage).mockResolvedValue({}));

// One filter bar serves every domain list; the path decides only the counts' domain.
const LISTS = [
  "/places",
  "/flights",
  "/lodging",
  "/rail",
  "/bus",
  "/ferry",
  "/rentals",
  "/cruises",
];

describe.each(LISTS)("purpose filter in the bar of %s", (path) => {
  it("sits inside the filter bar, in the row of its search box", () => {
    const { container } = at(path);
    const root = container.firstElementChild as HTMLElement;
    expect(root.contains(screen.getByTestId("purpose-filter-button"))).toBe(true);
    expect(root.contains(screen.getByPlaceholderText("Suchen…"))).toBe(true);
  });

  it("counts as an active filter: reset appears, and clears it from the URL", async () => {
    const onReset = vi.fn();
    at(`${path}?purpose=business&sort=date`, bar(onReset));
    await userEvent.click(screen.getByRole("button", { name: "common:filters.reset" }));
    expect(onReset).toHaveBeenCalled();
    expect(screen.getByTestId("where")).toHaveTextContent(`${path}?sort=date`);
    expect(screen.getByTestId("where")).not.toHaveTextContent("purpose=");
  });

  it("round-trips several purposes through the URL", async () => {
    at(`${path}?purpose=business%2Cunknown`);
    expect(screen.getByTestId("purpose-filter-button")).toHaveTextContent("+1");
    await userEvent.click(screen.getByTestId("purpose-filter-button"));
    const dialog = screen.getByRole("dialog", { name: "purpose:filter.label" });
    await userEvent.click(within(dialog).getByRole("button", { name: /^purpose:field\.unknown/ }));
    expect(screen.getByTestId("where")).toHaveTextContent(`${path}?purpose=business`);
  });
});

describe("purpose filter outside the bar's own page", () => {
  it("offers no reset while no purpose is chosen", () => {
    at("/flights");
    expect(screen.queryByRole("button", { name: "common:filters.reset" })).toBeNull();
  });

  it("an empty list under a purpose says nothing matches, and its reset takes the purpose away", async () => {
    at(
      "/flights?purpose=business",
      <ListEmptyState filtered={false} emptyTitle="Leer" emptyHint="Hinweis" onReset={vi.fn()} />
    );
    expect(screen.queryByText("Leer")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "common:filters.reset" }));
    expect(screen.getByTestId("where")).not.toHaveTextContent("purpose=");
  });

  it("the place collections get the same control and reset from PurposeOnlyFilterBar", async () => {
    at("/places/lists?purpose=private", <PurposeOnlyFilterBar />);
    expect(screen.getByTestId("purpose-filter-button")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "common:filters.reset" }));
    expect(screen.getByTestId("where")).not.toHaveTextContent("purpose=");
  });
});
