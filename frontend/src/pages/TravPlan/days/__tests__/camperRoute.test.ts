import { describe, expect, it } from "vitest";
import { routePlan, place } from "../../route/__tests__/routeFixture";
import { newStage, newStation, routeTotals } from "../../route/routeModel";
import { targetsFor } from "../../drop/matchBooking";
import { addNightOps } from "../../route/addNight";
import { buildDayPlan } from "../dayPlan";
import { camperJourney, type JourneyDraft } from "../camperRoute";

const genoa = place("Genova", 44.41, 8.91);
const palermo = place("Palermo", 38.13, 13.37);
const stop: JourneyDraft = {
  kind: "stop",
  day: "2026-05-03",
  time: "11:00",
  minutes: 90,
  activity: "Dom",
  note: "",
  place: place("Monreale", 38.08, 13.28),
};
const ferry: JourneyDraft = {
  kind: "ferry",
  from: genoa,
  to: palermo,
  overnight: true,
  day: "2026-05-03",
  time: "21:30",
  minutes: null,
  note: "",
};
function trip() {
  const { state, schedule } = routePlan();
  state.stations[0].night = { kind: "pitch" };
  state.stations[1].nights = 0;
  state.stations[2].pinnedDay = state.endDay;
  state.stations[2].nights = 0;
  state.stations[2].place = state.stations[0].place;
  state.stages[1].toStationId = "c";
  schedule!.stations[1].departDay = stop.day;
  schedule!.stations[2] = { stationId: "c", arriveDay: state.endDay, departDay: state.endDay };
  return { state, timing: schedule! };
}
describe("motorhome route edits", () => {
  it("adds a crossing before the pinned way home in a single batch", () => {
    const { state, timing } = trip();
    const { ops } = camperJourney(state, timing, ferry);
    expect(ops?.filter((op) => op.type === "move_station")).toMatchObject([
      { toIndex: 2 },
      { toIndex: 3 },
    ]);
    expect(ops?.slice(-1)[0]).toMatchObject({
      collection: "stages",
      value: { toStationId: "c", mode: "drive" },
    });
    expect(ops?.length).toBeLessThanOrEqual(10);
    expect(state.stations).toHaveLength(3);
  });
  it("reuses the departure port and retains the way home", () => {
    const { state, timing } = trip();
    state.stations[1].place = genoa;
    const { ops } = camperJourney(state, timing, ferry);
    expect(ops?.filter((op) => op.type === "move_station")).toHaveLength(1);
    expect(ops?.slice(-2)[0]).toMatchObject({
      collection: "stages",
      value: { fromStationId: "b", mode: "ferry" },
    });
    expect(ops?.slice(-1)[0]).toMatchObject({
      collection: "stages",
      value: { id: "g2", toStationId: "c", mode: "drive" },
    });
  });
  it("uses a zero-night arrival for a stay at that same port without another drive", () => {
    const { state, timing } = trip();
    state.stations[1].place = palermo;
    state.stages[0].mode = "ferry";
    expect(addNightOps(state, timing, stop.day, palermo, 2, "pitch", state.endDay!)).toMatchObject([
      {
        type: "upsert",
        collection: "stations",
        value: { id: "b", nights: 2, night: { kind: "pitch" } },
      },
    ]);
  });
  it("keeps a multi-night base intact on an excursion", () => {
    const { state, timing } = trip();
    expect(camperJourney(state, timing, { ...stop, day: "2026-05-02" }).ops).toMatchObject([
      {
        collection: "items",
        value: { stationId: "a", place: "Monreale", title: "Dom", duration: 90 },
      },
    ]);
  });
  it("refuses a second overnight crossing and a stop too late for departure", () => {
    const { state, timing } = trip();
    Object.assign(state.stages[1], { mode: "ferry", overnight: true, departTime: "12:00" });
    timing.stages = [{ stageId: "g2", departDay: stop.day, arriveDay: "2026-05-04" }];
    expect(camperJourney(state, timing, ferry).error).toBe("onboard");
    expect(camperJourney(state, timing, stop).error).toBe("beforeFerry");
    expect(
      camperJourney(state, timing, { ...stop, time: "08:00" }).ops?.slice(-1)[0]
    ).toMatchObject({
      collection: "stages",
      value: { mode: "drive", toStationId: "b" },
    });
  });
  it("protects fixed bookings and rejects impossible day ferries", () => {
    const { state, timing } = trip();
    expect(camperJourney(state, timing, { ...ferry, to: genoa }).error).toBe("samePort");
    expect(camperJourney(state, timing, { ...ferry, day: state.endDay! }).error).toBe("late");
    expect(camperJourney(state, timing, { ...ferry, overnight: false, minutes: 150 }).error).toBe(
      "duration"
    );
    expect(
      camperJourney(state, timing, { ...ferry, overnight: false, minutes: 25 }).ops
    ).toBeDefined();
    state.stages[1].bookingId = "bk-booked";
    expect(camperJourney(state, timing, ferry).error).toBe("fixed");
  });
  it("orders same-day legs by route, counts the night aboard and skips detached stages", () => {
    const { state, timing } = trip();
    const dock = newStation(genoa, 0);
    const cross = {
      ...newStage(dock.id, "c"),
      mode: "ferry" as const,
      overnight: true,
      bookingId: "bk-hold",
    };
    const detached = { ...newStage("a", "c"), mode: "ferry" as const };
    state.stations.splice(2, 0, dock);
    state.stages[1].toStationId = dock.id;
    state.stages.unshift(cross, detached);
    timing.stages = state.stages.map((g) => ({
      stageId: g.id,
      departDay: stop.day,
      arriveDay: g === cross ? "2026-05-04" : stop.day,
    }));
    const rows = buildDayPlan(state, timing, [stop.day, "2026-05-04"]).days;
    expect(rows[0].legs.map((l) => l.stage.id)).toEqual(["g1", "g2", cross.id]);
    expect(rows[0].aboard?.stage.id).toBe(cross.id);
    expect(rows[1].aboard).toBeNull();
    expect(routeTotals(state).nights).toBe(3);
    expect(targetsFor(state, { kind: "ferry" })).toEqual([{ kind: "stage", stageId: cross.id }]);
  });
});
