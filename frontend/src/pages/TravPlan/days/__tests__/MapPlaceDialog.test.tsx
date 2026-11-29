import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MapPlaceDialog } from "../MapPlaceDialog";
import type { PlanCtx } from "../../planContext";
import { routePlan } from "../../route/__tests__/routeFixture";

const mocks = vi.hoisted(() => ({ nearby: vi.fn(), resolve: vi.fn() }));
vi.mock("../../route/nearbyPlaces", () => ({
  nearbyPlaces: mocks.nearby,
  resolvePlace: mocks.resolve,
}));
vi.mock("../../../../hooks/useTranslation", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${Object.values(opts).join(",")}` : key,
    i18n: { language: "de" },
  }),
}));
vi.mock("../../format", () => ({ planDay: (d: string) => d }));

const plan = routePlan();
const bergen = { name: "Bergen", lat: 60.39, lon: 5.32, country: "NO", zone: null, ref: null };
const setup = (action: Parameters<typeof MapPlaceDialog>[0]["action"]) => {
  const mutate = vi.fn().mockResolvedValue(true),
    onClose = vi.fn();
  const ctx = { plan, state: plan.state, busy: false, mutate } as unknown as PlanCtx;
  render(<MapPlaceDialog ctx={ctx} action={action} lastDay="2026-05-10" onClose={onClose} />);
  return { mutate, onClose };
};

describe("MapPlaceDialog", () => {
  beforeEach(() => {
    mocks.nearby.mockReset();
    mocks.resolve.mockImplementation(async (p) => ({ ...p, zone: "Europe/Oslo" }));
  });

  it("moves a dragged night to the place picked there", async () => {
    mocks.nearby.mockResolvedValue({ degraded: false, places: [bergen] });
    const { mutate, onClose } = setup({ kind: "move", stationId: "b", at: { lat: 60, lon: 5 } });
    await userEvent.click(await screen.findByRole("button", { name: "Bergen · NO" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mutate).toHaveBeenCalledWith({
      type: "upsert",
      collection: "stations",
      value: expect.objectContaining({
        id: "b",
        title: "Bergen",
        nights: 1,
        place: { ...bergen, zone: "Europe/Oslo" },
      }),
    });
  });

  it("adds a night on the open day from a tap on the map", async () => {
    mocks.nearby.mockResolvedValue({ degraded: false, places: [bergen] });
    const { mutate } = setup({ kind: "night", day: "2026-05-07", at: { lat: 60, lon: 5 } });
    await userEvent.click(await screen.findByRole("button", { name: "Bergen · NO" }));
    await waitFor(() =>
      expect(mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "upsert",
          collection: "stations",
          value: expect.objectContaining({ title: "Bergen", nights: 1 }),
        })
      )
    );
  });

  it("says the lookup did not happen and writes nothing", async () => {
    mocks.nearby.mockResolvedValue({ degraded: true, places: [] });
    const { mutate } = setup({ kind: "move", stationId: "b", at: { lat: 60, lon: 5 } });
    expect(await screen.findByText("days.map.degraded")).toBeInTheDocument();
    expect(mutate).not.toHaveBeenCalled();
  });

  it("writes a new night as one step where the page offers steps", async () => {
    mocks.nearby.mockResolvedValue({ degraded: false, places: [bergen] });
    const runStep = vi.fn().mockResolvedValue(true),
      mutate = vi.fn(),
      onClose = vi.fn();
    const ctx = { plan, state: plan.state, busy: false, mutate, runStep } as unknown as PlanCtx;
    render(
      <MapPlaceDialog
        ctx={ctx}
        action={{ kind: "night", day: "2026-05-07", at: { lat: 60, lon: 5 } }}
        lastDay="2026-05-10"
        onClose={onClose}
      />
    );
    await userEvent.click(await screen.findByRole("button", { name: "Bergen · NO" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(runStep).toHaveBeenCalledTimes(1);
    expect(runStep.mock.calls[0][0].ops.length).toBeGreaterThan(1);
    expect(mutate).not.toHaveBeenCalled();
  });
});

describe("clampNights", () => {
  it("keeps the nights between one and the most a place can have", async () => {
    const { clampNights } = await import("../AddNightDialog");
    expect([clampNights("0"), clampNights("3"), clampNights("999"), clampNights("x")]).toEqual([
      1, 3, 60, 1,
    ]);
  });
});
