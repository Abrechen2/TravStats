import { describe, expect, it, beforeEach, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";

vi.mock("../../../hooks/useTranslation", () => ({
  useTranslation: () => ({
    t: (k: string, o?: Record<string, unknown>) => (o?.name ? `${k}:${String(o.name)}` : k),
    i18n: { language: "de" },
    ready: true,
  }),
}));
vi.mock("../../../lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));
vi.mock("../../location/LocationInput", () => ({ LocationInput: () => null }));
const searchStations = vi.fn();
const getRide = vi.fn();
vi.mock("../../../lib/api/rail", () => ({
  railApi: {
    searchStations: (...a: unknown[]) => searchStations(...a),
    get: (...a: unknown[]) => getRide(...a),
  },
}));

import { RailViaStopsSection } from "../RailViaStopsSection";
import { makeRailJourney } from "./railJourneyFixture";
import type { RailJourney, RailViaStop } from "../../../types/rail";

const FULDA = {
  id: 7,
  name: "Fulda",
  uic: "8000115",
  dbId: null,
  shortCode: null,
  lat: 50.5545,
  lon: 9.6839,
  country: "DE",
  timezone: "Europe/Berlin",
};
const stop = (name: string, lat: number): RailViaStop => ({ name, lat, lon: 9 });

function Harness({
  journey = null,
  initial = null,
  onValue,
}: {
  journey?: RailJourney | null;
  initial?: RailViaStop[] | null;
  onValue?: (v: RailViaStop[]) => void;
}): JSX.Element {
  const [value, setValue] = useState<RailViaStop[] | null>(initial);
  return (
    <RailViaStopsSection
      journey={journey}
      value={value}
      onChange={(next) => {
        onValue?.(next);
        setValue(next);
      }}
    />
  );
}

beforeEach(() => {
  searchStations.mockReset();
  getRide.mockReset();
});

describe("RailViaStopsSection (forgejo#449)", () => {
  it("adds a picked catalogue station, then offers an empty search again", async () => {
    searchStations.mockResolvedValue([FULDA]);
    const seen = vi.fn();
    render(<Harness onValue={seen} />);
    expect(screen.getByRole("button", { name: "rail:via.add" })).toBeDisabled();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "Fulda" } });
    fireEvent.click(await screen.findByRole("button", { name: /Fulda/ }));
    fireEvent.click(screen.getByRole("button", { name: "rail:via.add" }));
    expect(seen).toHaveBeenCalledWith([
      { lat: 50.5545, lon: 9.6839, name: "Fulda", stationCode: "8000115" },
    ]);
    expect(screen.getByRole("combobox")).toHaveValue("");
    expect(screen.getByText("Fulda")).toBeInTheDocument();
  });

  it("reorders and removes with labelled buttons", () => {
    const seen = vi.fn();
    render(<Harness initial={[stop("A", 1), stop("B", 2), stop("C", 3)]} onValue={seen} />);
    fireEvent.click(screen.getByRole("button", { name: "rail:via.up:B" }));
    expect(seen).toHaveBeenLastCalledWith([stop("B", 2), stop("A", 1), stop("C", 3)]);
    fireEvent.click(screen.getByRole("button", { name: "rail:via.remove:C" }));
    expect(seen).toHaveBeenLastCalledWith([stop("B", 2), stop("A", 1)]);
    expect(screen.getByRole("button", { name: "rail:via.up:B" })).toBeDisabled();
  });

  it("stops at ten via-stops and says so instead of hiding the search", () => {
    const ten = Array.from({ length: 10 }, (_, i) => stop(`S${i}`, i));
    render(<Harness initial={ten} />);
    expect(screen.getByText("rail:via.limit")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("tells the user a failed station search failed", async () => {
    searchStations.mockRejectedValue(new Error("down"));
    render(<Harness />);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "Fulda" } });
    expect(await screen.findByText("rail:station.searchError")).toBeInTheDocument();
  });

  it("an edit from the logbook list reads the stored list first and blocks editing when that fails", async () => {
    getRide.mockRejectedValueOnce(new Error("down"));
    const journey = makeRailJourney();
    render(<Harness journey={journey} />);
    expect(await screen.findByText("rail:via.loadError")).toBeInTheDocument();
    // Adding to a list we could not read would overwrite it.
    expect(screen.queryByRole("combobox")).toBeNull();
    getRide.mockResolvedValueOnce({ ...journey, viaStops: [stop("Kassel", 51)] });
    fireEvent.click(screen.getByRole("button", { name: "rail:via.retry" }));
    await waitFor(() => expect(screen.getByText("Kassel")).toBeInTheDocument());
    expect(screen.getByRole("combobox")).toBeInTheDocument();
  });

  it("treats a detail without viaStops (older server) as unknown, not as an empty list", async () => {
    getRide.mockResolvedValueOnce(makeRailJourney());
    render(<Harness journey={makeRailJourney()} />);
    expect(await screen.findByText("rail:via.loadError")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("a ride that already carries its list does not fetch it again", () => {
    render(<Harness journey={makeRailJourney({ viaStops: [stop("Kassel", 51)] })} />);
    expect(getRide).not.toHaveBeenCalled();
    expect(screen.getByText("Kassel")).toBeInTheDocument();
  });
});
