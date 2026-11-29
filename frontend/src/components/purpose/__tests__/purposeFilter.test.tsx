import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

import PurposeFilterControl from "../PurposeFilterControl";
import { purposeApi } from "../../../lib/api/purpose";
import {
  purposeFilterFor,
  purposeFilterOf,
  purposeFilterValuesOf,
  setPurposeFilter,
} from "../../../lib/purposeFilter";

vi.mock("../../../lib/api/purpose", () => ({
  purposeApi: { usage: vi.fn(), catalogue: vi.fn() },
}));

function Where(): JSX.Element {
  const l = useLocation();
  return <p data-testid="where">{`${l.pathname}${l.search}`}</p>;
}

const at = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="*"
          element={
            <>
              <PurposeFilterControl />
              <Where />
            </>
          }
        />
      </Routes>
    </MemoryRouter>
  );

beforeEach(() => vi.clearAllMocks());
afterEach(() => setPurposeFilter(null));

describe("purpose filter: URL and requests", () => {
  it("reads the filter from the page URL only on pages that take it", () => {
    expect(purposeFilterOf({ pathname: "/flights", search: "?purpose=builtin:trade_fair" })).toBe(
      "builtin:trade_fair"
    );
    expect(purposeFilterOf({ pathname: "/settings", search: "?purpose=business" })).toBeNull();
    expect(purposeFilterOf({ pathname: "/trips", search: "?purpose=nonsense" })).toBeNull();
  });

  it("rides only on GETs of the entry routes while a page holds it", () => {
    setPurposeFilter("builtin:vacation");
    expect(purposeFilterFor("get", "/flights")).toBe("builtin:vacation");
    expect(purposeFilterFor("get", "/stats/years")).toBe("builtin:vacation");
    expect(purposeFilterFor("post", "/flights")).toBeNull();
    expect(purposeFilterFor("get", "/purpose/catalogue")).toBeNull();
    setPurposeFilter(null);
    expect(purposeFilterFor("get", "/flights")).toBeNull();
  });
});

const openMenu = async (): Promise<void> => {
  await userEvent.click(screen.getByTestId("purpose-filter-button"));
};

describe("PurposeFilterControl", () => {
  it("is a multi-select: chips write a comma list into the URL and keep the other parameters", async () => {
    vi.mocked(purposeApi.usage).mockResolvedValue({ flight: { "builtin:trade_fair": 3 } });
    at("/flights?sort=date");
    await openMenu();
    await userEvent.click(screen.getByRole("button", { name: /^purpose:builtin\.trade_fair/ }));
    await userEvent.click(screen.getByRole("button", { name: /^purpose:field\.unknown/ }));
    expect(screen.getByTestId("where")).toHaveTextContent(
      "/flights?sort=date&purpose=builtin%3Atrade_fair%2Cunknown"
    );
    // Taking one away keeps the other; "Alle" clears the filter.
    await userEvent.click(screen.getByRole("button", { name: /^purpose:builtin\.trade_fair/ }));
    expect(screen.getByTestId("where")).toHaveTextContent("/flights?sort=date&purpose=unknown");
    await userEvent.click(screen.getByRole("button", { name: /^purpose:filter\.all$/ }));
    expect(screen.getByTestId("where")).toHaveTextContent("/flights?sort=date");
    expect(screen.getByTestId("where")).not.toHaveTextContent("purpose=");
  });

  it("round-trips the URL: a chosen purpose is pressed after a reload, and the button names it", async () => {
    vi.mocked(purposeApi.usage).mockResolvedValue({});
    at("/rail?purpose=builtin%3Atrade_fair%2Cunknown");
    expect(screen.getByTestId("purpose-filter-button")).toHaveTextContent(
      "purpose:filter.label: purpose:builtin.trade_fair +1"
    );
    await openMenu();
    expect(screen.getByRole("button", { name: /^purpose:builtin\.trade_fair/ })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
    expect(screen.getByRole("button", { name: /^purpose:filter\.all$/ })).toHaveAttribute(
      "aria-pressed",
      "false"
    );
  });

  it("names how many entries of the page's domain carry each purpose", async () => {
    vi.mocked(purposeApi.usage).mockResolvedValue({
      flight: { "builtin:trade_fair": 3, unknown: 2 },
      rail: { "builtin:trade_fair": 7 },
    });
    at("/flights");
    await openMenu();
    expect(
      await screen.findByRole("button", { name: /purpose:builtin\.trade_fair\s*3/ })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /purpose:field\.unknown\s*2/ })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /purpose:filter\.allOfKind\.business\s*3/ })
    ).toBeInTheDocument();
  });

  it("says so when the counts could not be loaded, and still filters", async () => {
    vi.mocked(purposeApi.usage).mockRejectedValue(new Error("boom"));
    at("/trips");
    await openMenu();
    expect(await screen.findByRole("status")).toHaveTextContent("purpose:filter.countsFailed");
    await userEvent.click(screen.getByRole("button", { name: /^purpose:field\.unknown/ }));
    await waitFor(() =>
      expect(screen.getByTestId("where")).toHaveTextContent("/trips?purpose=unknown")
    );
  });

  it("renders nothing on a page that takes no filter", () => {
    vi.mocked(purposeApi.usage).mockResolvedValue({});
    at("/settings");
    expect(screen.queryByTestId("purpose-filter")).toBeNull();
  });
});

describe("purpose filter limit", () => {
  it("a filter at the server's limit leaves the other chips off instead of dropping to 'Alle'", async () => {
    vi.mocked(purposeApi.usage).mockResolvedValue({});
    const custom = Array.from(
      { length: 24 },
      (_, i) => `custom:00000000-0000-4000-8000-${String(i).padStart(12, "0")}`
    ).join(",");
    expect(
      purposeFilterValuesOf({ pathname: "/flights", search: `?purpose=${custom}` })
    ).toHaveLength(24);
    expect(
      purposeFilterValuesOf({ pathname: "/flights", search: `?purpose=${custom},unknown` })
    ).toEqual([]);
  });
});

describe("purpose filter lists", () => {
  it("reads several comma-joined purposes and refuses a list with one unknown value", () => {
    expect(
      purposeFilterOf({ pathname: "/flights", search: "?purpose=builtin%3Avacation%2Cunknown" })
    ).toBe("builtin:vacation,unknown");
    expect(
      purposeFilterOf({ pathname: "/flights", search: "?purpose=builtin%3Avacation%2Cnope" })
    ).toBeNull();
  });
});
