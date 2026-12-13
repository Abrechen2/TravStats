import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import { UnconfirmedTimeBadge, UnconfirmedTimeNote } from "../UnconfirmedTime";
import { buildFlightFilterQuery } from "../../../lib/flights/flightListQuery";
import { flightsApi } from "../../../lib/api";
import type { Flight } from "../../../types";

vi.mock("../../../lib/api", () => ({ flightsApi: { update: vi.fn() } }));

const CONFIRM = { name: /confirmTime|Zeit bestätigen|Confirm time/ };
const flight = (over: Partial<Flight> = {}): Flight => ({ id: "f1", ...over }) as Flight;

describe("unconfirmed flight time", () => {
  beforeEach(() => vi.resetAllMocks());

  it("shows nothing for a proven flight and a badge for an unproven one", () => {
    const { rerender } = render(<UnconfirmedTimeBadge flight={flight()} />);
    expect(screen.queryByText(/timeUnconfirmed|unbestätigt|unconfirmed/)).toBeNull();
    rerender(<UnconfirmedTimeBadge flight={flight({ timeUnconfirmed: true })} />);
    expect(screen.getByText(/timeUnconfirmed|unbestätigt|unconfirmed/)).toBeInTheDocument();
  });

  it("confirms the time with one update and tells the page to reload", async () => {
    vi.mocked(flightsApi.update).mockResolvedValue(flight());
    const onConfirmed = vi.fn();
    render(
      <MemoryRouter>
        <UnconfirmedTimeNote flight={flight({ timeUnconfirmed: true })} onConfirmed={onConfirmed} />
      </MemoryRouter>
    );
    await userEvent.click(screen.getByRole("button", CONFIRM));
    expect(flightsApi.update).toHaveBeenCalledWith("f1", { timeConfirmed: true });
    expect(onConfirmed).toHaveBeenCalled();
  });

  it("says so when the confirmation fails", async () => {
    vi.mocked(flightsApi.update).mockRejectedValue(new Error("boom"));
    render(
      <MemoryRouter>
        <UnconfirmedTimeNote flight={flight({ timeUnconfirmed: true })} onConfirmed={vi.fn()} />
      </MemoryRouter>
    );
    await userEvent.click(screen.getByRole("button", CONFIRM));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });

  it("sends a legacy-tagged flight to the inbox card instead of a confirm button", () => {
    render(
      <MemoryRouter>
        <UnconfirmedTimeNote
          flight={flight({ timeUnconfirmed: true, depTimeSemantics: "LEGACY_FAKE_UTC" })}
          onConfirmed={vi.fn()}
        />
      </MemoryRouter>
    );
    expect(screen.queryByRole("button", CONFIRM)).toBeNull();
    expect(screen.getByRole("link")).toHaveAttribute("href", "/pending-updates#zone-completion");
  });

  it("the list query carries the filter only when it is on", () => {
    const base = {
      search: "",
      status: "all",
      year: "all",
      month: "all",
      airline: "all",
      trip: "all",
      special: "all",
    } as const;
    expect(buildFlightFilterQuery({ ...base, unconfirmed: true }).timeUnconfirmed).toBe("true");
    expect(buildFlightFilterQuery({ ...base, unconfirmed: false }).timeUnconfirmed).toBeUndefined();
  });
});
