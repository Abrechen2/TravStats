import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { useState } from "react";
import TripSelectField from "../TripSelectField";
import { tripsApi } from "../../../../lib/api/trips";
import type { Trip } from "../../../../types";

vi.mock("../../../../lib/api/trips", () => ({
  tripsApi: { getAll: vi.fn() },
}));

const trips = [
  {
    id: "trip-march",
    name: "Frühling",
    startDate: "2026-03-04T00:00:00.000Z",
    endDate: "2026-03-08T00:00:00.000Z",
  },
] as unknown as Trip[];

function Harness({ day }: { day: string }): JSX.Element {
  const [tripId, setTripId] = useState("");
  return (
    <>
      <TripSelectField value={tripId} onChange={setTripId} entryDate={day} />
      <output data-testid="trip">{tripId}</output>
    </>
  );
}

async function pick(): Promise<void> {
  await waitFor(() => expect(screen.getByRole("option", { name: "Frühling" })).toBeInTheDocument());
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "trip-march" } });
}

describe("TripSelectField — a trip far from the entry (forgejo#469)", () => {
  beforeEach(() => {
    vi.mocked(tripsApi.getAll).mockReset().mockResolvedValue(trips);
  });

  it("warns when the chosen trip lies more than 14 days from the entry, and still lets it be chosen", async () => {
    render(<Harness day="2006-06-11" />);
    await pick();
    expect(screen.getByTestId("trip")).toHaveTextContent("trip-march");
    expect(screen.getByTestId("trip-distance-note")).toBeInTheDocument();
  });

  it("stays quiet for an entry a few days outside the trip", async () => {
    render(<Harness day="2026-03-13" />);
    await pick();
    expect(screen.queryByTestId("trip-distance-note")).toBeNull();
  });

  it("does not warn for a day after the start of an open-ended trip", async () => {
    vi.mocked(tripsApi.getAll).mockResolvedValue([
      { id: "trip-march", name: "Frühling", startDate: "2026-03-04T00:00:00.000Z", endDate: null },
    ] as unknown as Trip[]);
    render(<Harness day="2026-06-30" />);
    await pick();
    expect(screen.queryByTestId("trip-distance-note")).toBeNull();
  });

  it("says nothing while no trip is chosen", async () => {
    render(<Harness day="2006-06-11" />);
    await waitFor(() => expect(tripsApi.getAll).toHaveBeenCalled());
    expect(screen.queryByTestId("trip-distance-note")).toBeNull();
  });
});
