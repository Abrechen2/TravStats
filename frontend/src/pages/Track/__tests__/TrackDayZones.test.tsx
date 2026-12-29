import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { TravTrackDay } from "../../../lib/api/travtrack";

vi.mock("../../../hooks/useTranslation", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key} ${JSON.stringify(opts)}` : key,
  }),
}));

import TrackDayZones from "../TrackDayZones";
import TrackTimeline from "../TrackTimeline";

const base = (over: Partial<TravTrackDay>): TravTrackDay => ({
  date: "2026-12-01",
  zone: "Europe/Berlin",
  segments: [],
  coverage: [],
  context: [],
  pointCount: 0,
  truncated: false,
  ...over,
});

const changed = base({
  zoneSource: "flight",
  dayRule: "local",
  windows: [
    {
      fromAt: "2026-11-30T23:00:00Z",
      untilAt: "2026-12-01T23:00:00Z",
      zone: "Europe/Berlin",
      rule: "local",
    },
  ],
  zoneChanges: [{ at: "2026-12-01T12:00:00Z", from: "Europe/Berlin", to: "America/New_York" }],
  context: [
    {
      kind: "rail",
      id: "r1",
      label: "Zug",
      href: "/rail/r1",
      anchor: { lat: 0, lon: 0 },
      unlabelled: false,
      fromMs: Date.parse("2026-12-01T09:00:00Z"),
      untilMs: Date.parse("2026-12-01T09:00:00Z"),
    },
    {
      kind: "rail",
      id: "r2",
      label: "Bus",
      href: "/rail/r2",
      anchor: { lat: 0, lon: 0 },
      unlabelled: false,
      fromMs: Date.parse("2026-12-01T15:00:00Z"),
      untilMs: Date.parse("2026-12-01T15:00:00Z"),
    },
  ],
});

describe("TrackDayZones", () => {
  it("shows no notice for a zone change that leaves the clock alone (Berlin to Vienna)", () => {
    render(
      <TrackDayZones
        day={{
          ...changed,
          zoneChanges: [{ at: "2026-12-01T12:00:00Z", from: "Europe/Berlin", to: "Europe/Vienna" }],
        }}
      />
    );
    expect(screen.queryByTestId("track-zone-change")).toBeNull();
  });

  it("keeps the notice for Berlin to London and decides Berlin to Tunis at the instant", () => {
    const at = (iso: string, to: string) => ({ at: iso, from: "Europe/Berlin", to });
    render(
      <TrackDayZones
        day={{
          ...changed,
          zoneChanges: [
            at("2026-12-01T12:00:00Z", "Europe/London"),
            at("2026-12-01T13:00:00Z", "Africa/Tunis"),
            at("2026-07-01T13:00:00Z", "Africa/Tunis"),
          ],
        }}
      />
    );
    expect(screen.getAllByTestId("track-zone-change")).toHaveLength(2);
  });

  it("words a zone change once, on both clocks", () => {
    render(<TrackDayZones day={changed} />);
    const note = screen.getByTestId("track-zone-change").textContent ?? "";
    expect(screen.getAllByTestId("track-zone-change")).toHaveLength(1);
    // 12:00Z is 13:00 in Berlin and 07:00 in New York: both clocks, both zones.
    expect(note).toContain("Europe/Berlin");
    expect(note).toContain("America/New_York");
    expect(note).toMatch(/13:00|1:00/);
    expect(note).toMatch(/07:00|7:00/);
    expect(screen.getByTestId("track-day-zone-source").textContent).toBe(
      "track:travelDay.source.flight"
    );
  });

  it("shows 'Übersprungen' for a date with no window instead of an empty day", () => {
    render(<TrackDayZones day={base({ zoneSource: "device", windows: [], zoneChanges: [] })} />);
    expect(screen.getByTestId("track-day-skipped").textContent).toContain(
      "track:travelDay.skipped"
    );
    expect(screen.queryByTestId("track-day-zones")).toBeNull();
  });

  it("lists every window when the clock repeated the date", () => {
    render(
      <TrackDayZones
        day={base({
          zoneSource: "flight",
          windows: [
            { fromAt: "2026-12-01T00:00:00Z", untilAt: "2026-12-01T04:00:00Z", zone: "Asia/Tokyo" },
            {
              fromAt: "2026-12-01T20:00:00Z",
              untilAt: "2026-12-02T08:00:00Z",
              zone: "America/Los_Angeles",
            },
          ],
        })}
      />
    );
    expect(screen.getByTestId("track-day-windows")).toBeTruthy();
  });

  it("renders nothing for an older server that sends none of the fields", () => {
    const { container } = render(<TrackDayZones day={base({})} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("TrackTimeline across a zone change", () => {
  it("words each row on the clock in force at that row", () => {
    render(
      <MemoryRouter>
        <TrackTimeline day={changed} />
      </MemoryRouter>
    );
    const rows = screen.getByTestId("track-timeline").querySelectorAll("li");
    // 09:00Z → 10:00 Berlin; 15:00Z → 10:00 New York (not 16:00 on the departure clock).
    expect(rows[0].textContent).toMatch(/10:00/);
    expect(rows[1].textContent).toMatch(/10:00/);
    expect(rows[1].textContent).not.toMatch(/16:00/);
  });
});
