import { describe, it, expect, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { DaysAndMap } from "../DaysAndMap";
import { calendarDays, type PlanCtx } from "../../planContext";
import { routePlan } from "../../route/__tests__/routeFixture";

const map = vi.hoisted(() => ({
  props: [] as {
    selectedId: string | null;
    onSelect: (id: string) => void;
    movable?: (s: { id: string }) => boolean;
    onPick?: (at: { lat: number; lon: number }) => void;
  }[],
}));
vi.mock("../../../../hooks/useTranslation", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${Object.values(opts).join(",")}` : key,
  }),
}));
vi.mock("../../format", () => ({ planDay: (d: string) => d, planRange: (a: string) => a }));
vi.mock("../../route/nearbyPlaces", () => ({
  nearbyPlaces: async () => ({ degraded: false, places: [] }),
  resolvePlace: async (p: unknown) => p,
}));
vi.mock("../../../../lib/webgl2", () => ({ probeWebGL2: () => true }));
vi.mock("../../route/RouteMap", () => ({
  default: (p: { selectedId: string | null; onSelect: (id: string) => void }) => {
    map.props.push(p);
    return <div data-testid="map">{p.selectedId ?? "none"}</div>;
  },
}));

describe("DaysAndMap", () => {
  it("names the booked flight and explains how to add map points without inventing stations", async () => {
    const plan = routePlan();
    plan.state.stations = [];
    plan.state.stages = [];
    plan.state.bookings = [
      { ...plan.state.bookings[0], kind: "flight", originPlace: "FRA", place: "LIS" },
    ];
    const ctx = {
      plan,
      state: plan.state,
      days: ["2026-05-01"],
      prefix: "/plan/t",
    } as unknown as PlanCtx;
    render(
      <MemoryRouter>
        <DaysAndMap ctx={ctx} />
      </MemoryRouter>
    );
    expect(await screen.findByText(/FRA → LIS/)).toBeInTheDocument();
    expect(screen.getByText("airport.mapHint")).toBeInTheDocument();
  });

  it("rings the night of the picked day on the map, and a marker picks its first day", async () => {
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    const plan = routePlan();
    const ctx = {
      plan,
      state: plan.state,
      days: calendarDays("2026-05-01", "2026-05-07"),
      prefix: "/plan/x",
      busy: false,
    } as unknown as PlanCtx;
    render(
      <MemoryRouter>
        <DaysAndMap ctx={ctx} />
      </MemoryRouter>
    );
    expect(await screen.findByTestId("map")).toHaveTextContent("none");
    await userEvent.click(screen.getAllByRole("button", { name: "days.night:Kiel" })[1]);
    const kiel = plan.state.stations[0].id;
    expect(screen.getByTestId("map")).toHaveTextContent(kiel);
    const oslo = plan.state.stations[2].id;
    act(() => map.props[map.props.length - 1].onSelect(oslo));
    expect(await screen.findByTestId("map")).toHaveTextContent(oslo);
    expect(window.HTMLElement.prototype.scrollIntoView).toHaveBeenCalled();
    // The start has no night of its own: its marker opens the first day and stays ringed.
    act(() => map.props[map.props.length - 1].onSelect(kiel));
    expect(await screen.findByTestId("map")).toHaveTextContent(kiel);
    expect(document.getElementById("day-2026-05-01")!.firstElementChild).toBeTruthy();
  });

  it("lets flexible nights be dragged, and a tap on the map asks for the first open day", async () => {
    const plan = routePlan();
    const ctx = {
      plan,
      state: plan.state,
      days: calendarDays("2026-05-01", "2026-05-10"),
      prefix: "/plan/x",
      busy: false,
    } as unknown as PlanCtx;
    render(
      <MemoryRouter>
        <DaysAndMap ctx={ctx} />
      </MemoryRouter>
    );
    await screen.findByTestId("map");
    const last = map.props[map.props.length - 1];
    // Kiel is the start (and booked); Gothenburg and Oslo are free to move.
    expect(plan.state.stations.map((s) => last.movable?.(s))).toEqual([false, true, true]);
    act(() => last.onPick?.({ lat: 60, lon: 5 }));
    // Oslo's nights end on the 7th: the 7th is the first day without a night.
    expect(await screen.findByText("days.map.nightTitle:2026-05-07")).toBeInTheDocument();
  });
});
