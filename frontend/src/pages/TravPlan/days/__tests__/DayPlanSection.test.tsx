import { describe, it, expect, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { DayPlanSection } from "../DayPlanSection";
import type { PlanCtx } from "../../planContext";
import { calendarDays } from "../../planContext";
import type { PlanView } from "../../../../lib/api/travplan";
import { planFixture } from "../../__tests__/planFixture";
import { routePlan } from "../../route/__tests__/routeFixture";

vi.mock("../../../../hooks/useTranslation", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${Object.values(opts).join(",")}` : key,
  }),
}));
const mocks = vi.hoisted(() => ({ places: vi.fn() }));
vi.mock("../../../../lib/api/travplan", () => ({ travplanApi: { places: mocks.places } }));
vi.mock("../../format", () => ({
  planDay: (d: string) => d,
  planRange: (a: string, b: string) => `${a}–${b}`,
}));

const ctx = (plan: PlanView, days = calendarDays("2026-05-01", "2026-05-07")): PlanCtx =>
  ({ plan, state: plan.state, days, prefix: "/plan/route-trip" }) as unknown as PlanCtx;

const show = (c: PlanCtx) =>
  render(
    <MemoryRouter>
      <DayPlanSection ctx={c} />
    </MemoryRouter>
  );

const card = (day: string) => document.getElementById("day-" + day)!;

describe("DayPlanSection", () => {
  it.each(["unconfirmed", "confirmed", "cancelled", "skipped"] as const)(
    "matches readiness for a %s hotel, leaving checkout night available",
    (execution) => {
      const plan = planFixture();
      plan.state.bookings = [
        {
          id: "h",
          kind: "hotel",
          title: "Harbour",
          day: "2026-05-01",
          endDay: "2026-05-03",
          overnight: true,
        },
      ] as PlanView["state"]["bookings"];
      plan.state.items = [
        { id: "i", bookingId: "h", day: "2026-05-01", title: "Harbour", kind: "hotel", execution },
      ] as PlanView["state"]["items"];
      show(ctx(plan));
      for (const day of ["2026-05-01", "2026-05-02"]) {
        const row = within(card(day));
        if (execution === "cancelled" || execution === "skipped") {
          expect(row.getByText("days.addNight")).toBeInTheDocument();
        } else {
          expect(row.queryByText("days.addNight")).toBeNull();
          expect(row.getByText("days.bookedNight:Harbour,2026-05-03")).toBeInTheDocument();
        }
      }
      expect(within(card("2026-05-03")).getByText("days.addNight")).toBeInTheDocument();
    }
  );

  it("lets long route and overnight labels wrap and grow inside their day card", () => {
    const plan = routePlan();
    plan.state.stations[0].title = "Koblenz, Rheinland-Pfalz, Deutschland";
    plan.state.stations[1].title = "Mainz, Rheinland-Pfalz, Deutschland";
    plan.schedule!.stages = [{ stageId: "g1", departDay: "2026-05-03", arriveDay: "2026-05-03" }];
    show(ctx(plan));
    const day = within(card("2026-05-03"));
    for (const button of [
      day.getByRole("button", { name: /days.editLeg:Koblenz/ }),
      day.getByRole("button", { name: /days.night:Mainz/ }),
    ]) {
      expect(button).toHaveStyle({
        whiteSpace: "normal",
        height: "auto",
        overflowWrap: "anywhere",
        maxWidth: "100%",
      });
      expect(button).toHaveTextContent("Mainz, Rheinland-Pfalz, Deutschland");
    }
  });

  it("shows every day on its own, with its night and the leg travelled on it", () => {
    const base = routePlan();
    show(
      ctx({
        ...base,
        schedule: {
          ...base.schedule!,
          stages: [{ stageId: "g1", departDay: "2026-05-03", arriveDay: "2026-05-03" }],
        },
      })
    );
    expect(screen.getAllByRole("heading", { level: 2 })).toHaveLength(7);
    expect(screen.getAllByRole("button", { name: "days.night:Kiel" })).toHaveLength(2);
    expect(within(card("2026-05-02")).getByText("days.nightOf:2,2")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "days.editLeg:Kiel,Gothenburg" })).toHaveTextContent(
      "route.mode.drive: Kiel → Gothenburg"
    );
    expect(within(card("2026-05-07")).getByText("days.home")).toBeInTheDocument();
  });

  it("offers a night on every open day but the last, and names the stations without a day", () => {
    const base = routePlan();
    show(
      ctx({
        ...base,
        schedule: {
          ...base.schedule!,
          stations: [
            { stationId: "a", arriveDay: "2026-05-01", departDay: "2026-05-03" },
            { stationId: "b", arriveDay: null, departDay: null },
            { stationId: "c", arriveDay: null, departDay: null },
          ],
        },
      })
    );
    expect(screen.getByText(/days.undated:Gothenburg, Oslo/)).toBeInTheDocument();
    // 3rd to 6th have no night; the 7th is the way home.
    expect(screen.getAllByRole("button", { name: "days.addNight" })).toHaveLength(4);
    expect(within(card("2026-05-07")).queryByRole("button", { name: "days.addNight" })).toBeNull();
  });

  it("takes an overnight crossing as the day's night instead of asking for one", () => {
    const base = routePlan();
    // Kiel ends on the 3rd; nothing is planned for the night of the 7th but the ferry onwards.
    const overnight = {
      ...base,
      state: {
        ...base.state,
        stages: base.state.stages.map((g) =>
          g.id === "g2" ? { ...g, mode: "ferry" as const, overnight: true } : g
        ),
        stations: base.state.stations.map((s) => (s.id === "b" ? { ...s, nights: 0 } : s)),
      },
      schedule: {
        ...base.schedule!,
        stations: [
          { stationId: "a", arriveDay: "2026-05-01", departDay: "2026-05-03" },
          { stationId: "b", arriveDay: "2026-05-03", departDay: "2026-05-03" },
          { stationId: "c", arriveDay: "2026-05-04", departDay: "2026-05-07" },
        ],
        stages: [
          { stageId: "g1", departDay: "2026-05-03", arriveDay: "2026-05-03" },
          { stageId: "g2", departDay: "2026-05-03", arriveDay: "2026-05-04" },
        ],
      },
    };
    show(ctx(overnight));
    expect(
      within(card("2026-05-03")).getByText("days.aboard:route.mode.ferry")
    ).toBeInTheDocument();
    expect(within(card("2026-05-03")).queryByText("days.open")).toBeNull();
  });

  it("shows a cruise's port days and sea days, with nothing to plan for a night at sea", () => {
    const base = routePlan();
    const cruise = {
      ...base,
      state: {
        ...base.state,
        tripType: "cruise" as const,
        stages: base.state.stages.map((g) =>
          g.id === "g2" ? { ...g, mode: "ferry" as const, overnight: true } : g
        ),
        stations: base.state.stations.map((s) => (s.id === "b" ? { ...s, nights: 0 } : s)),
      },
      schedule: {
        ...base.schedule!,
        stations: [
          { stationId: "a", arriveDay: "2026-05-01", departDay: "2026-05-03" },
          { stationId: "b", arriveDay: "2026-05-03", departDay: "2026-05-03" },
          { stationId: "c", arriveDay: "2026-05-05", departDay: "2026-05-07" },
        ],
        stages: [
          { stageId: "g1", departDay: "2026-05-03", arriveDay: "2026-05-03" },
          { stageId: "g2", departDay: "2026-05-03", arriveDay: "2026-05-05" },
        ],
      },
    };
    show(ctx(cruise));
    const port = within(card("2026-05-03")),
      sea = within(card("2026-05-04"));
    expect(port.getByText(/days\.portDay:Gothenburg/)).toBeInTheDocument();
    expect(port.getByText("days.aboardShip")).toBeInTheDocument();
    expect(sea.getByText(/days\.seaDay/)).toBeInTheDocument();
    expect(sea.getByText("days.aboardShip")).toBeInTheDocument();
    expect(sea.queryByText("days.addNight")).toBeNull();
    expect(within(card("2026-05-05")).getByText(/days\.portDay:Oslo/)).toBeInTheDocument();
  });

  it("asks for dates when the trip has none", () => {
    show(ctx(routePlan(), []));
    expect(screen.getByText("days.noDates")).toBeInTheDocument();
  });

  it("adding a night writes the place onto the route from that day", async () => {
    const base = routePlan();
    const mutate = vi.fn().mockResolvedValue(true);
    mocks.places.mockResolvedValue({
      places: [
        {
          source: "geo",
          visits: null,
          place: { name: "Bergen", lat: 60.4, lon: 5.3, country: "NO", zone: null, ref: null },
        },
      ],
      unavailable: [],
    });
    render(
      <MemoryRouter>
        <DayPlanSection
          ctx={{
            ...ctx({
              ...base,
              schedule: {
                ...base.schedule!,
                stations: [
                  { stationId: "a", arriveDay: "2026-05-01", departDay: "2026-05-03" },
                  { stationId: "b", arriveDay: null, departDay: null },
                  { stationId: "c", arriveDay: null, departDay: null },
                ],
              },
            }),
            mutate,
            busy: false,
          }}
        />
      </MemoryRouter>
    );
    await userEvent.click(
      within(card("2026-05-05")).getByRole("button", { name: "days.addNight" })
    );
    await userEvent.type(screen.getByRole("textbox", { name: "days.nightSearch" }), "berg");
    await userEvent.click(await screen.findByRole("button", { name: /Bergen/ }));
    await waitFor(() =>
      expect(mutate).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "upsert",
          collection: "stations",
          value: expect.objectContaining({ title: "Bergen", pinnedDay: "2026-05-05" }),
        })
      )
    );
  });
});

describe("planning an idea from the day plan", () => {
  const ideas = [
    {
      id: "i1",
      title: "Teatro Massimo",
      category: "Kultur",
      priority: "maybe",
      note: "",
      itemId: null,
    },
    { id: "i2", title: "Monreale", category: "Ausflug", priority: "must", note: "", itemId: null },
  ] as PlanView["state"]["ideas"];

  it("puts a picked idea on the day it is picked on, must-dos offered first", async () => {
    const base = routePlan();
    const mutate = vi.fn().mockResolvedValue(true);
    render(
      <MemoryRouter>
        <DayPlanSection
          ctx={{ ...ctx({ ...base, state: { ...base.state, ideas } }), mutate, busy: false }}
        />
      </MemoryRouter>
    );
    const dayCard = card("2026-05-05");
    const ideaPicker = within(dayCard).getByRole("combobox", { name: "days.pickIdea" });
    expect(
      within(ideaPicker)
        .getAllByRole("option")
        .map((o) => o.textContent)
    ).toEqual(["days.pickIdeaPrompt:2", "Monreale · options.must", "Teatro Massimo"]);
    await userEvent.selectOptions(ideaPicker, "i2");
    expect(mutate).toHaveBeenCalledWith(
      expect.objectContaining({ type: "assign_idea", ideaId: "i2", day: "2026-05-05" })
    );
  });

  it("offers nothing when every idea already has a day", () => {
    const base = routePlan();
    show(ctx({ ...base, state: { ...base.state, ideas: [] } }));
    expect(screen.queryByRole("combobox", { name: "days.pickIdea" })).not.toBeInTheDocument();
  });
});

describe("working on a day", () => {
  const legPlan = () => {
    const base = routePlan();
    return {
      ...base,
      state: {
        ...base.state,
        tasks: [{ id: "t1", title: "Gas", due: "2026-05-03", done: false }],
      },
      schedule: {
        ...base.schedule!,
        stages: [{ stageId: "g1", departDay: "2026-05-03", arriveDay: "2026-05-03" }],
      },
    };
  };
  const render2 = (over: Partial<PlanCtx>) =>
    render(
      <MemoryRouter>
        <DayPlanSection ctx={{ ...ctx(legPlan()), busy: false, ...over }} />
      </MemoryRouter>
    );

  it("ticks a task off where it is due", async () => {
    const mutate = vi.fn().mockResolvedValue(true);
    render2({ mutate });
    await userEvent.click(screen.getByRole("checkbox", { name: "days.task:Gas" }));
    expect(mutate).toHaveBeenCalledWith({
      type: "upsert",
      collection: "tasks",
      value: expect.objectContaining({ id: "t1", done: true }),
    });
  });

  it("adds an entry on the day it was asked for", async () => {
    const edit = vi.fn();
    render2({ edit });
    await userEvent.click(
      within(card("2026-05-03")).getByRole("button", { name: "days.addEntry" })
    );
    expect(edit).toHaveBeenCalledWith("items", expect.objectContaining({ day: "2026-05-03" }));
  });

  it("opens the leg's editor from the day it is travelled", async () => {
    render2({});
    await userEvent.click(screen.getByRole("button", { name: "days.editLeg:Kiel,Gothenburg" }));
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("offers to set the dates when the trip has none", async () => {
    const editTrip = vi.fn();
    render(
      <MemoryRouter>
        <DayPlanSection ctx={{ ...ctx(routePlan(), []), editTrip }} />
      </MemoryRouter>
    );
    await userEvent.click(screen.getByRole("button", { name: "days.setDates" }));
    expect(editTrip).toHaveBeenCalled();
  });
});
