import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PlanCreate } from "../PlanCreate";
import { routePlan } from "../route/__tests__/routeFixture";
import type { PlanView } from "../../../lib/api/travplan";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  write: vi.fn(),
  places: vi.fn(),
  t: (key: string, opts?: Record<string, unknown>) =>
    opts ? `${key}:${Object.values(opts).join(",")}` : key,
}));
vi.mock("../../../hooks/useTranslation", () => ({
  useTranslation: () => ({ t: mocks.t, i18n: { language: "de" } }),
}));
vi.mock("../../../lib/api/travplan", () => ({
  travplanApi: { create: mocks.create, write: mocks.write, places: mocks.places },
}));

const rosenheim = {
  name: "Rosenheim",
  lat: 47.86,
  lon: 12.12,
  country: "DE",
  zone: "Europe/Berlin",
  ref: null,
};
const emptyPlan = (): PlanView => {
  const p = routePlan();
  return { ...p, state: { ...p.state, shape: "stay", stations: [], stages: [] } };
};

async function fillBasics(name = "Sizilien") {
  await userEvent.type(screen.getByLabelText("create.name"), name);
  await userEvent.type(screen.getByLabelText("fields.startDay"), "2027-06-01");
  await userEvent.type(screen.getByLabelText("create.until"), "2027-06-14");
}
const finish = () => screen.getByRole("button", { name: "create.finish" });

describe("PlanCreate", () => {
  beforeEach(() => {
    mocks.create.mockReset().mockResolvedValue(emptyPlan());
    mocks.write.mockReset().mockImplementation(async (plan) => plan);
    mocks.places.mockReset();
  });

  it("asks for no pace and no time zone", () => {
    render(<PlanCreate onClose={vi.fn()} onCreated={vi.fn()} />);
    expect(screen.queryByLabelText("fields.pace")).toBeNull();
    expect(screen.queryByLabelText("fields.timezone")).toBeNull();
  });

  it("needs a name and both days", async () => {
    render(<PlanCreate onClose={vi.fn()} onCreated={vi.fn()} />);
    expect(finish()).toBeDisabled();
    await fillBasics();
    expect(finish()).toBeEnabled();
  });

  it("a motorhome trip becomes a route with the vehicle, from the start and back", async () => {
    mocks.places.mockResolvedValue({
      places: [{ source: "geo", visits: null, place: rosenheim }],
      unavailable: [],
    });
    const onCreated = vi.fn();
    render(<PlanCreate onClose={vi.fn()} onCreated={onCreated} />);
    await fillBasics();
    await userEvent.type(screen.getByRole("textbox", { name: "create.startSearch" }), "rosen");
    await userEvent.click(await screen.findByRole("button", { name: /Rosenheim/ }));
    await userEvent.click(finish());
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(mocks.create).toHaveBeenCalledWith("Sizilien", {
      destination: "Rosenheim",
      startDay: "2027-06-01",
      endDay: "2027-06-14",
      timezone: "Europe/Berlin",
      latitude: 47.86,
      longitude: 12.12,
      travelers: 2,
      tripType: "motorhome",
      budget: null,
      currency: "EUR",
    });
    const ops = mocks.write.mock.calls.map((c) => c[1]);
    expect(ops[0]).toMatchObject({
      type: "route_settings",
      shape: "route",
      vehicle: { kind: "motorhome" },
    });
    const stations = ops.filter((o) => o.collection === "stations").map((o) => o.value);
    expect(stations).toHaveLength(2);
    expect(stations.map((s) => [s.title, s.nights, s.pinnedDay])).toEqual([
      ["Rosenheim", 0, null],
      ["Rosenheim", 0, "2027-06-14"],
    ]);
  });

  it("“Sonstiges” writes no route and asks for no start", async () => {
    render(<PlanCreate onClose={vi.fn()} onCreated={vi.fn()} />);
    await fillBasics();
    await userEvent.click(screen.getByRole("button", { name: "create.type.other" }));
    expect(screen.queryByRole("textbox", { name: "create.startSearch" })).toBeNull();
    await userEvent.click(finish());
    await waitFor(() => expect(mocks.create).toHaveBeenCalled());
    expect(mocks.create.mock.calls[0][1]).toMatchObject({ tripType: "other" });
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("a failure after the trip exists is shown, and the retry does not create a second one", async () => {
    mocks.write.mockReset();
    mocks.write.mockImplementationOnce(() => Promise.reject(new Error("down")));
    mocks.write.mockImplementation(async (plan) => plan);
    const onCreated = vi.fn();
    render(<PlanCreate onClose={vi.fn()} onCreated={onCreated} />);
    await fillBasics();
    await userEvent.click(finish());
    expect(await screen.findByText(/create.partial/)).toBeInTheDocument();
    await userEvent.click(finish());
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(mocks.create).toHaveBeenCalledTimes(1);
  });

  it("a retry after a later step failed goes on from the latest revision", async () => {
    mocks.places.mockResolvedValue({
      places: [{ source: "geo", visits: null, place: rosenheim }],
      unavailable: [],
    });
    let n = 0;
    mocks.write.mockReset().mockImplementation((plan: PlanView, op: { type: string }) => {
      n += 1;
      if (n === 2) return Promise.reject(new Error("down"));
      return Promise.resolve({
        ...plan,
        revision: plan.revision + 1,
        state: op.type === "route_settings" ? { ...plan.state, shape: "route" } : plan.state,
      });
    });
    render(<PlanCreate onClose={vi.fn()} onCreated={vi.fn()} />);
    await fillBasics();
    await userEvent.type(screen.getByRole("textbox", { name: "create.startSearch" }), "rosen");
    await userEvent.click(await screen.findByRole("button", { name: /Rosenheim/ }));
    await userEvent.click(finish());
    expect(await screen.findByText(/create.partial/)).toBeInTheDocument();
    await userEvent.click(finish());
    await waitFor(() => expect(n).toBeGreaterThan(3));
    const ops = mocks.write.mock.calls.map((c) => c[1].type);
    // route_settings once; the retry starts from the plan that already has it.
    expect(ops.filter((o) => o === "route_settings")).toHaveLength(1);
    expect(mocks.write.mock.calls[2][0].revision).toBe(routePlan().revision + 1);
  });
});
