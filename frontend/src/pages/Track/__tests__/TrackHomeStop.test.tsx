import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { TravTrackLeg, TravTrackStop } from "../../../lib/api/travtrackLegs";

vi.mock("../../../hooks/useTranslation", () => ({
  useTranslation: () => ({
    t: (key: string, o?: Record<string, unknown>) =>
      o && Object.keys(o).length > 0 ? `${key} ${JSON.stringify(o)}` : key,
    i18n: { language: "de" },
  }),
}));

import TrackLegList from "../TrackLegList";

/**
 * Owner, 2026-12-09, from his own day: the night at home was "Stopp 7 h 54, gemessen 0 min" and the
 * evening "Riedering - fester Ort". Home reads "Daheim" with the house icon, grey and collapsed;
 * a drive the phone left no fixes for reads "Mögliche Fahrt", never a route.
 */

const HOUR = 60 * 60_000;
const home = (extra: Partial<TravTrackStop> = {}): TravTrackStop => ({
  fromMs: 0,
  untilMs: 8 * HOUR,
  anchor: { lat: 47.8, lon: 12.1 },
  stayRef: null,
  place: {
    name: "Riedering",
    lat: 47.8,
    lon: 12.1,
    source: "fixed",
    placeId: "home",
    kind: "home",
  },
  folded: { fixCount: 3 },
  coverage: { observedMs: 0, inferredMs: 8 * HOUR, gaps: [{ fromMs: 0, untilMs: 8 * HOUR }] },
  ...extra,
});

const possible: TravTrackLeg = {
  id: "a-b",
  fromMs: 8 * HOUR,
  untilMs: 9 * HOUR,
  mode: "unknown",
  modeSource: "auto",
  confidence: "low",
  entryRef: null,
  distanceM: 40_000,
  durationMs: HOUR,
  movingMs: null,
  avgSpeedMps: null,
  maxSpeedMps: null,
  ascentM: null,
  descentM: null,
  bounds: [12.1, 47.8, 12.1, 48.16],
  ranges: [],
  possible: true,
};

const renderList = (
  stops: TravTrackStop[],
  legs: TravTrackLeg[] = [],
  selected: number | null = null
) =>
  render(
    <MemoryRouter>
      <TrackLegList
        date="2026-12-09"
        zone="UTC"
        legs={legs}
        stops={stops}
        selection={
          selected === null ? null : { kind: "stop", date: "2026-12-09", fromMs: selected }
        }
        onSelect={() => {}}
      />
    </MemoryRouter>
  );

describe("the home stop in the day list", () => {
  it("is one grey 'Daheim' line: no residence name, no coverage bar, no 'fester Ort'", () => {
    renderList([home()]);
    expect(screen.getByTestId("track-stop-home").textContent).toBe("track:stop.place.home");
    expect(screen.getByTestId("track-stop-row").getAttribute("data-home")).toBe("true");
    expect(screen.queryByText(/Riedering/)).toBeNull();
    expect(screen.queryByTestId("track-stop-coverage")).toBeNull();
    expect(screen.queryByTestId("track-stop-place-source")).toBeNull();
  });

  it("opens to its detail when selected, still called 'Daheim' and not 'fester Ort'", () => {
    renderList([home()], [], 0);
    expect(screen.getByTestId("track-stop-place-name").textContent).toContain(
      "track:stop.place.home"
    );
    expect(screen.queryByTestId("track-stop-place-source")).toBeNull();
    expect(screen.getByTestId("track-stop-coverage")).toBeTruthy();
  });

  it("keeps another fixed place as it was: its name and 'fester Ort'", () => {
    const office = home({
      place: { name: "Büro", lat: 1, lon: 1, source: "fixed", placeId: "w", kind: "work" },
    });
    renderList([office], [], 0);
    expect(screen.getByTestId("track-stop-place-name").textContent).toContain("Büro");
    expect(screen.getByTestId("track-stop-place-source").textContent).toBe(
      "track:stop.place.fixed"
    );
  });
});

describe("a possible drive in the day list", () => {
  it("is named 'Mögliche Fahrt' with the straight line marked as approximate and the reason said", () => {
    renderList([], [possible]);
    const row = screen.getByTestId("track-leg-row");
    expect(row.textContent).toContain("track:legs.possible");
    expect(row.textContent).toContain("≈");
    expect(screen.getByTestId("track-leg-possible-note").textContent).toBe(
      "track:legs.possibleNote"
    );
  });
});
