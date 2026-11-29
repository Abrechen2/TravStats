import { describe, it, expect } from "vitest";
import { addNightOps } from "../addNight";
import { place, routeState } from "./routeFixture";
import type { PlanState, PlanStation, RouteSchedule } from "../../../../lib/api/travplan";

const cefalu = place("Cefalù", 38.04, 14.02);
// routeState: Kiel (2 nights) → Gothenburg (1) → Oslo (3), trip 2026-05-01 … 05-10.
const schedule = (s: PlanState): RouteSchedule =>
  ({
    stations: [
      { stationId: s.stations[0].id, arriveDay: "2026-05-01", departDay: "2026-05-03" },
      { stationId: s.stations[1].id, arriveDay: "2026-05-03", departDay: "2026-05-04" },
      { stationId: s.stations[2].id, arriveDay: "2026-05-04", departDay: "2026-05-07" },
    ],
    stages: [],
    lastDay: "2026-05-07",
    conflicts: [],
    unresolved: [],
  }) as unknown as RouteSchedule;

const added = (ops: ReturnType<typeof addNightOps>) =>
  (ops.find((o) => o.type === "upsert" && o.collection === "stations") as { value: unknown })
    .value as PlanStation;

describe("addNightOps", () => {
  it("on the first open day follows the night before, unpinned", () => {
    const s = routeState();
    const ops = addNightOps(s, schedule(s), "2026-05-07", cefalu, 2, "pitch", "2026-05-10");
    expect(added(ops)).toMatchObject({
      title: "Cefalù",
      nights: 2,
      pinnedDay: null,
      night: { kind: "pitch" },
    });
    expect(ops).toContainEqual({ type: "move_station", id: added(ops).id, toIndex: 3 });
  });

  it("further on pins the day and leaves the gap open", () => {
    const s = routeState();
    const ops = addNightOps(s, schedule(s), "2026-05-08", cefalu, 1, "pitch", "2026-05-10");
    expect(added(ops)).toMatchObject({ pinnedDay: "2026-05-08", nights: 1 });
  });

  it("never runs past the last day", () => {
    const s = routeState();
    expect(
      added(addNightOps(s, schedule(s), "2026-05-08", cefalu, 5, "pitch", "2026-05-10")).nights
    ).toBe(2);
  });

  it("an idea night starts with no candidates", () => {
    const s = routeState();
    expect(
      added(addNightOps(s, schedule(s), "2026-05-07", cefalu, 1, "idea", "2026-05-10")).night
    ).toEqual({
      kind: "idea",
      candidates: [],
    });
  });

  it("a plan without places becomes a route and gets its first place", () => {
    const s: PlanState = { ...routeState(), shape: "stay", stations: [], stages: [] };
    const ops = addNightOps(s, undefined, "2026-05-01", cefalu, 2, "spontaneous", "2026-05-10");
    expect(ops[0]).toEqual({ type: "route_settings", shape: "route" });
    expect(added(ops)).toMatchObject({ pinnedDay: null, nights: 2 });
    const later = addNightOps(s, undefined, "2026-05-04", cefalu, 1, "spontaneous", "2026-05-10");
    expect(added(later).pinnedDay).toBe("2026-05-04");
  });
});

describe("addNightOps and the way home", () => {
  it("puts a night before the way home, never after it", () => {
    const base = routeState();
    const start = base.stations[0];
    const home = { ...start, id: "home", nights: 0, pinnedDay: "2026-05-10" };
    const s: PlanState = { ...base, stations: [start, home], stages: [] };
    const sched = {
      stations: [
        { stationId: start.id, arriveDay: "2026-05-01", departDay: "2026-05-03" },
        { stationId: "home", arriveDay: "2026-05-03", departDay: "2026-05-03" },
      ],
      stages: [],
    } as unknown as RouteSchedule;
    const ops = addNightOps(s, sched, "2026-05-04", cefalu, 1, "pitch", "2026-05-10");
    expect(ops).toContainEqual({ type: "move_station", id: added(ops).id, toIndex: 1 });
  });
});
