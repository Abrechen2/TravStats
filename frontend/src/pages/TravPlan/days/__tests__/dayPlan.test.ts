import { describe, it, expect } from "vitest";
import { buildDayPlan } from "../dayPlan";
import { routePlan, routeState } from "../../route/__tests__/routeFixture";
import { calendarDays } from "../../planContext";
import type { PlanItem, RouteSchedule } from "../../../../lib/api/travplan";

const item = (id: string, day: string | null, time: string | null, over: Partial<PlanItem> = {}) =>
  ({
    id,
    title: id,
    kind: "activity",
    day,
    time,
    duration: null,
    timezone: null,
    place: "",
    note: "",
    booked: false,
    bookingId: null,
    stationId: null,
    execution: "unconfirmed",
    source: null,
    ...over,
  }) as PlanItem;

const schedule = (): RouteSchedule => ({
  ...routePlan().schedule!,
  stages: [
    { stageId: "g1", departDay: "2026-05-03", arriveDay: "2026-05-03" },
    { stageId: "g2", departDay: "2026-05-04", arriveDay: "2026-05-04" },
  ],
});
const days = calendarDays("2026-05-01", "2026-05-07");

describe("day plan", () => {
  it("says where each night is spent and which leg is driven on which day", () => {
    const plan = buildDayPlan(routeState(), schedule(), days);
    expect(plan.days.map((d) => [d.day, d.night?.title ?? null])).toEqual([
      ["2026-05-01", "Kiel"],
      ["2026-05-02", "Kiel"],
      ["2026-05-03", "Gothenburg"],
      ["2026-05-04", "Oslo"],
      ["2026-05-05", "Oslo"],
      ["2026-05-06", "Oslo"],
      ["2026-05-07", null],
    ]);
    const travel = plan.days[2];
    expect(travel.legs.map((l) => `${l.from.title}>${l.to.title}`)).toEqual(["Kiel>Gothenburg"]);
    expect(travel.arrivals.map((s) => s.title)).toEqual(["Gothenburg"]);
    // The start is where the trip begins, not a place reached on day one.
    expect(plan.days[0].arrivals).toEqual([]);
    expect(plan.undated).toEqual([]);
  });

  it("leaves a day it cannot place without a night instead of guessing", () => {
    const unknown: RouteSchedule = {
      ...schedule(),
      stations: [
        { stationId: "a", arriveDay: "2026-05-01", departDay: "2026-05-03" },
        { stationId: "b", arriveDay: null, departDay: null },
        { stationId: "c", arriveDay: null, departDay: null },
      ],
      stages: [{ stageId: "g1", departDay: "2026-05-03", arriveDay: null }],
    };
    const plan = buildDayPlan(routeState({ measured: false }), unknown, days);
    expect(plan.days[3].night).toBeNull();
    expect(plan.days[2].legs).toHaveLength(1);
    expect(plan.undated.map((s) => s.title)).toEqual(["Gothenburg", "Oslo"]);
  });

  it("puts the day's plans in time order and leaves out what was skipped or cancelled", () => {
    const state = {
      ...routeState(),
      items: [
        item("dinner", "2026-05-02", "19:00"),
        item("museum", "2026-05-02", "10:00"),
        item("someday", "2026-05-02", null),
        item("skipped", "2026-05-02", "12:00", { execution: "skipped" }),
        item("other day", "2026-05-05", "09:00"),
      ],
      tasks: [
        { id: "t1", title: "Gas", due: "2026-05-02", done: false },
        { id: "t2", title: "Done", due: "2026-05-02", done: true },
      ],
    };
    const day = buildDayPlan(state, schedule(), days).days[1];
    expect(day.items.map((i) => i.id)).toEqual(["museum", "dinner", "someday"]);
    expect(day.tasks.map((t) => [t.title, t.done])).toEqual([
      ["Gas", false],
      ["Done", true],
    ]);
  });

  it("shows a booking with its leg, not twice", () => {
    const base = routeState();
    const state = {
      ...base,
      stages: base.stages.map((g) => (g.id === "g1" ? { ...g, bookingId: "bk-booked" } : g)),
    };
    const plan = buildDayPlan(state, schedule(), days);
    expect(plan.days[2].bookings.map((b) => b.id)).toEqual(["bk-hold"]);
  });
});

describe("bookings an entry carries", () => {
  it("shows a booking once, with its entry, and not at all when the entry was cancelled", () => {
    const state = {
      ...routeState(),
      items: [
        item("ferry dinner", "2026-05-03", "19:00", { bookingId: "bk-booked", booked: true }),
        item("dropped", "2026-05-03", "08:00", { bookingId: "bk-hold", execution: "cancelled" }),
      ],
    };
    const day = buildDayPlan(state, schedule(), days).days[2];
    expect(day.items.map((i) => i.id)).toEqual(["ferry dinner"]);
    expect(day.bookings).toEqual([]);
  });
});

describe("the way home before it is reached", () => {
  it("is not listed as a place without a day", () => {
    const base = routeState();
    const start = base.stations[0];
    const home = { ...start, id: "home", nights: 0 };
    const state = { ...base, stations: [start, home], stages: [] };
    expect(buildDayPlan(state, schedule(), days).undated).toEqual([]);
    // Any other place without a journey still is.
    const other = { ...home, place: { ...home.place, lat: 1 } };
    expect(buildDayPlan({ ...state, stations: [start, other] }, schedule(), days).undated).toEqual([
      other,
    ]);
  });
});

describe("a journey to a pinned place", () => {
  it("is travelled on the day it arrives, not when the night before ended", () => {
    const base = routeState();
    const stations = base.stations.map((x, i) => (i === 2 ? { ...x, pinnedDay: "2026-05-06" } : x));
    const rows = buildDayPlan({ ...base, stations }, schedule(), days).days;
    // g2 leaves on the 4th by the schedule; Oslo is pinned to the 6th.
    expect(rows.find((r) => r.day === "2026-05-04")!.legs).toEqual([]);
    expect(rows.find((r) => r.day === "2026-05-06")!.legs.map((l) => l.stage.id)).toEqual(["g2"]);
  });

  it("keeps a booked journey on its own day", () => {
    const base = routeState();
    const stations = base.stations.map((x, i) => (i === 2 ? { ...x, pinnedDay: "2026-05-06" } : x));
    const stages = base.stages.map((g) => (g.id === "g2" ? { ...g, bookingId: "bk-booked" } : g));
    const rows = buildDayPlan({ ...base, stations, stages }, schedule(), days).days;
    expect(rows.find((r) => r.day === "2026-05-04")!.legs.map((l) => l.stage.id)).toEqual(["g2"]);
  });

  it("spends every night of a crossing on board and calls a day without land a sea day", () => {
    const state = routeState();
    const cruise = {
      ...state,
      stages: state.stages.map((g) =>
        g.id === "g1" ? { ...g, mode: "ferry" as const, overnight: true } : g
      ),
    };
    const crossing: RouteSchedule = {
      ...schedule(),
      stations: [
        { stationId: "a", arriveDay: "2026-05-01", departDay: "2026-05-03" },
        { stationId: "b", arriveDay: "2026-05-05", departDay: "2026-05-06" },
        { stationId: "c", arriveDay: "2026-05-06", departDay: "2026-05-07" },
      ],
      stages: [
        { stageId: "g1", departDay: "2026-05-03", arriveDay: "2026-05-05" },
        { stageId: "g2", departDay: "2026-05-06", arriveDay: "2026-05-06" },
      ],
    };
    const plan = buildDayPlan(cruise, crossing, days);
    expect(plan.days.map((d) => [d.day, d.aboard?.stage.id ?? null, d.seaDay])).toEqual([
      ["2026-05-01", null, false],
      ["2026-05-02", null, false],
      ["2026-05-03", "g1", false],
      ["2026-05-04", "g1", true],
      ["2026-05-05", null, false],
      ["2026-05-06", null, false],
      ["2026-05-07", null, false],
    ]);
  });

  it("puts a crossing to a later pinned place on the night before it lands, not on the gap", () => {
    const state = routeState();
    const pinned = {
      ...state,
      stages: state.stages.map((g) =>
        g.id === "g1" ? { ...g, mode: "ferry" as const, overnight: true } : g
      ),
      stations: state.stations.map((s) => (s.id === "b" ? { ...s, pinnedDay: "2026-05-07" } : s)),
    };
    const gap: RouteSchedule = {
      ...schedule(),
      stations: [
        { stationId: "a", arriveDay: "2026-05-01", departDay: "2026-05-03" },
        { stationId: "b", arriveDay: "2026-05-07", departDay: "2026-05-08" },
        { stationId: "c", arriveDay: "2026-05-08", departDay: "2026-05-10" },
      ],
      stages: [
        { stageId: "g1", departDay: "2026-05-03", arriveDay: "2026-05-04" },
        { stageId: "g2", departDay: "2026-05-08", arriveDay: "2026-05-08" },
      ],
    };
    const plan = buildDayPlan(pinned, gap, days);
    expect(plan.days.map((d) => [d.day, d.aboard?.stage.id ?? null, d.legs.length])).toEqual([
      ["2026-05-01", null, 0],
      ["2026-05-02", null, 0],
      ["2026-05-03", null, 0],
      ["2026-05-04", null, 0],
      ["2026-05-05", null, 0],
      ["2026-05-06", "g1", 1],
      ["2026-05-07", null, 0],
    ]);
  });
});
