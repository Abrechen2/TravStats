import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

vi.mock("../TripMoreMenu", () => ({ default: () => <div>more-menu</div> }));
vi.mock("../CoverSuggestDialog", () => ({ default: () => <div>cover-dialog</div> }));
vi.mock("../TripTravellers", () => ({ default: () => null }));
vi.mock("../../../hooks/useIsDemoAccount", () => ({ useIsDemoAccount: () => false }));

import TripHead from "../TripHead";
import type { Trip } from "../../../types";

const t = ((key: string) => key) as never;
const base = {
  id: "t1",
  name: "Lisbon",
  status: "completed",
  countries: [],
  companions: [],
  times: [],
  cruises: [],
  stops: [],
  flights: [],
} as unknown as Trip;

const renderHead = (trip: Trip) =>
  render(
    <MemoryRouter>
      <TripHead
        trip={trip}
        locale="de"
        t={t}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onChanged={vi.fn()}
      />
    </MemoryRouter>
  );

it("keeps day four of a five-day shared trip ongoing after a partial handover", () => {
  renderHead({
    ...base,
    travelDay: { n: 4, m: 5, today: "2026-12-30", zone: "Europe/Lisbon" },
    _count: { flights: 1, cruises: 0 },
  });
  expect(screen.getByText("trips:status.in_progress")).toBeInTheDocument();
  expect(screen.getByText("trips:travelDay.stagesCompleted")).toBeInTheDocument();
  expect(screen.queryByText("trips:status.completed")).toBeNull();
});

describe("trip head cover prompt", () => {
  it("does not nag on a trip without a cover: the suggestion lives in Bearbeiten", () => {
    renderHead({ ...base, coverImageUrl: null });
    expect(screen.queryByTestId("cover-suggest-prompt")).toBeNull();
  });

  it("stays quiet on a trip that already has a cover", () => {
    renderHead({ ...base, coverImageUrl: "/api/v1/trips/t1/photos/p/file" });
    expect(screen.queryByTestId("cover-suggest-prompt")).toBeNull();
  });

  it("still offers a new cover where the current one no longer loads", async () => {
    renderHead({ ...base, coverImageUrl: "/api/v1/trips/t1/photos/p/file" });
    fireEvent.error(document.querySelector("img")!);
    await userEvent.click(screen.getByTestId("cover-unavailable"));
    expect(screen.getByText("cover-dialog")).toBeInTheDocument();
  });
});
