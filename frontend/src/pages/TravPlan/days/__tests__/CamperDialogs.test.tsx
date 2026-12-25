import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import type { PlanPlace } from "../../../../lib/api/travplan";
import { calendarDays, type PlanCtx } from "../../planContext";
import { planFixture } from "../../__tests__/planFixture";
import { newStage, newStation } from "../../route/routeModel";
import { routePlan } from "../../route/__tests__/routeFixture";
import { DayPlanSection } from "../DayPlanSection";

const mocks = vi.hoisted(() => ({ places: vi.fn(), routeStage: vi.fn() }));
vi.mock("../../../../lib/api/travplan", () => ({ travplanApi: mocks }));
vi.mock("../../../../hooks/useTranslation", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? key + ":" + Object.values(opts).join(",") : key,
  }),
}));
vi.mock("../../format", () => ({ planDay: (d: string) => d }));

const genoa: PlanPlace = {
  name: "Genova",
  lat: 44.41,
  lon: 8.91,
  country: "IT",
  zone: "Europe/Rome",
  ref: { kind: "port", id: "ITGOA" },
};
const palermo: PlanPlace = {
  ...genoa,
  name: "Palermo",
  lat: 38.13,
  lon: 13.37,
  ref: { kind: "port", id: "ITPMO" },
};
const first = "2026-11-01";
const second = "2026-11-02";

function camperPlan() {
  const plan = planFixture();
  plan.state.tripType = "motorhome";
  plan.state.shape = "route";
  plan.state.destination = "Sicilia";
  plan.state.timezone = "Europe/Rome";
  return plan;
}

function show(plan = camperPlan()) {
  const user = userEvent.setup();
  const runStep = vi.fn<NonNullable<PlanCtx["runStep"]>>().mockResolvedValue(true);
  const setPlan = vi.fn();
  const ctx = {
    dropBooking: vi.fn(),
    setPlan,
    plan,
    state: plan.state,
    busy: false,
    days: calendarDays(plan.state.startDay, plan.state.endDay),
    prefix: "/plan/trip-one",
    runStep,
  } as unknown as PlanCtx;
  render(
    <MemoryRouter>
      <DayPlanSection ctx={ctx} />
    </MemoryRouter>
  );
  async function pick(label: string, place: PlanPlace) {
    const port = place.ref?.kind === "port";
    mocks.places.mockResolvedValue({
      places: [{ source: port ? "port" : "geocoder", place, visits: null }],
      unavailable: [],
    });
    await user.type(screen.getByLabelText(label), place.name);
    await user.click(await screen.findByRole("button", { name: new RegExp(place.name) }));
    expect(mocks.places).toHaveBeenLastCalledWith(place.name, "de", port ? "port" : "any");
  }
  return { user, runStep, pick, setPlan };
}

const button = (name: string) => screen.getByRole("button", { name });

describe("Motorhome day plan", () => {
  it("requests driving time for the selected leg only after an explicit click", async () => {
    const plan = routePlan();
    plan.state.tripType = "motorhome";
    plan.state.stages[0].durationMinutes = null;
    plan.schedule!.stages = [{ stageId: "g1", departDay: "2026-05-03", arriveDay: "2026-05-03" }];
    const answer = routePlan();
    mocks.routeStage.mockResolvedValue(answer);
    const { user, setPlan } = show(plan);
    expect(mocks.routeStage).not.toHaveBeenCalled();
    await user.click(button("camper.calculateLeg:Kiel,Gothenburg"));
    expect(mocks.routeStage).toHaveBeenCalledWith(plan, "g1", undefined);
    expect(setPlan).toHaveBeenCalledWith(answer);
  });

  it("plans two ports and a night aboard in one step and keeps the ferry unbooked", async () => {
    const { user, runStep, pick } = show();
    await user.click(button("camper.add"));
    await user.click(button("camper.ferry"));
    await pick("camper.from", genoa);
    expect(button("camper.reserve")).toBeDisabled();
    await pick("camper.to", palermo);
    expect(screen.getByLabelText("camper.overnight")).toBeChecked();
    expect(screen.getByText("camper.crossingHint:" + second)).toBeInTheDocument();
    await user.type(screen.getByLabelText("camper.depart"), "21:30");
    await user.type(screen.getByLabelText("fields.note"), "Kabine");
    expect(runStep).not.toHaveBeenCalled();
    await user.click(button("camper.reserve"));
    expect(runStep).toHaveBeenCalledTimes(1);
    const [{ ops }] = runStep.mock.calls[0];
    expect(ops).toMatchObject([
      { type: "upsert", collection: "stations", value: { place: genoa, nights: 0 } },
      { type: "upsert", collection: "stations", value: { place: palermo, nights: 0 } },
      {
        type: "upsert",
        collection: "bookings",
        value: { kind: "ferry", placeholder: true, day: first, time: "21:30" },
      },
      {
        type: "upsert",
        collection: "stages",
        value: { mode: "ferry", overnight: true, departTime: "21:30", note: "Kabine" },
      },
    ]);
    const [from, to, booking, stage] = ops.flatMap((op) =>
      op.type === "upsert" ? [op.value] : []
    );
    expect(stage).toMatchObject({
      fromStationId: from.id,
      toStationId: to.id,
      bookingId: booking.id,
    });
    expect(booking.stageId).toBe(stage.id);
  });

  it("adds a timed activity to a specific day without spending a night there", async () => {
    const { user, runStep, pick } = show();
    const day = within(document.getElementById("day-" + second)!);
    await user.click(day.getByRole("button", { name: "camper.short" }));
    expect(screen.getByLabelText("camper.day")).toHaveValue(second);
    await pick("camper.place", { ...palermo, name: "Cefalù", ref: null, lat: 38.04, lon: 14.02 });
    await user.type(screen.getByLabelText("camper.activity"), "Dom besichtigen");
    const start = screen.getByLabelText("camper.start");
    await user.type(start, "11:70");
    await user.type(screen.getByLabelText("camper.minutes"), "75");
    await user.click(button("camper.addStop"));
    expect(runStep).not.toHaveBeenCalled();
    await user.clear(start);
    await user.type(start, "11:00");
    await user.click(button("camper.addStop"));
    expect(runStep).toHaveBeenCalledTimes(1);
    const [{ ops }] = runStep.mock.calls[0];
    expect(ops).toMatchObject([
      { collection: "stations", value: { title: "Cefalù", nights: 0, pinnedDay: second } },
      {
        collection: "items",
        value: {
          title: "Dom besichtigen",
          day: second,
          time: "11:00",
          duration: 75,
          kind: "activity",
          booked: false,
          timezone: "Europe/Rome",
        },
      },
    ]);
    const [station, item] = ops.flatMap((op) => (op.type === "upsert" ? [op.value] : []));
    expect(item.stationId).toBe(station.id);
  });

  it("blocks reversed ticket times and replaces the planned crossing with the confirmed times", async () => {
    const plan = camperPlan();
    const from = newStation(genoa, 0),
      to = newStation(palermo, 0);
    const stage = newStage(from.id, to.id);
    stage.mode = "ferry";
    stage.overnight = true;
    stage.departTime = "21:30";
    stage.bookingId = "pending";
    plan.state.stations = [from, to];
    plan.state.stages = [stage];
    plan.state.bookings = [
      {
        ...routePlan().state.bookings[1],
        id: stage.bookingId,
        stageId: stage.id,
        title: "Genova → Palermo",
        originPlace: from.title,
        place: to.title,
        provider: "",
        day: first,
        time: stage.departTime,
        timezone: "Europe/Rome",
      },
    ];
    plan.schedule = {
      stations: [
        { stationId: from.id, arriveDay: first, departDay: first },
        { stationId: to.id, arriveDay: second, departDay: second },
      ],
      stages: [{ stageId: stage.id, departDay: first, arriveDay: second }],
      lastDay: second,
      conflicts: [],
      unresolved: [],
    };
    const { user, runStep } = show(plan);
    await user.click(button("camper.enter"));
    expect(button("camper.replace")).toBeDisabled();
    expect(screen.getByLabelText("camper.arrive")).toHaveValue(second);
    const departure = screen.getByLabelText(from.title);
    await user.clear(departure);
    await user.type(departure, "22:15");
    await user.type(screen.getByLabelText(to.title), "18:45");
    await user.type(screen.getByLabelText("camper.operator"), "GNV");
    await user.type(screen.getByLabelText("camper.reference"), " TEST-1 ");
    await user.selectOptions(screen.getByLabelText("camper.arrive"), first);
    expect(screen.getByText("camper.badTimes")).toBeInTheDocument();
    expect(button("camper.replace")).toBeDisabled();
    expect(runStep).not.toHaveBeenCalled();
    await user.selectOptions(screen.getByLabelText("camper.arrive"), second);
    await user.type(departure, "x");
    await user.click(button("camper.replace"));
    expect(runStep).not.toHaveBeenCalled();
    await user.clear(departure);
    await user.type(departure, "22:15");
    await user.click(button("camper.replace"));
    expect(runStep).toHaveBeenCalledTimes(1);
    expect(runStep.mock.calls[0][0].ops).toMatchObject([
      {
        type: "replace_placeholder",
        placeholderId: stage.bookingId,
        value: {
          stageId: stage.id,
          placeholder: false,
          day: first,
          time: "22:15",
          arrivalDay: second,
          arrivalTime: "18:45",
          provider: "GNV",
          reference: "TEST-1",
          timezone: "Europe/Rome",
          arrivalTimezone: "Europe/Rome",
        },
      },
      {
        type: "upsert",
        collection: "stages",
        value: { id: stage.id, bookingId: stage.bookingId, departTime: "22:15", overnight: true },
      },
    ]);
  });
});
