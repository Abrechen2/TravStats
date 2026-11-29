import { describe, it, expect } from "vitest";
import { assignBooking, keepBooking, updateBooking } from "../assignBooking";
import { routePlan } from "../../route/__tests__/routeFixture";
import type { PlanBooking, PlanState } from "../../../../lib/api/travplan";

const { state, schedule } = routePlan();
const booking = (over: Partial<PlanBooking>): PlanBooking => ({
  ...state.bookings[0],
  id: "new",
  reference: "X1",
  ...over,
});
const value = (op: unknown) => (op as { value: Record<string, unknown> }).value;

describe("assignBooking to a journey", () => {
  it("links the ticket and takes its mode, day and time", () => {
    const ferry = booking({ kind: "ferry", day: "2026-05-03", time: "18:30" });
    const step = assignBooking(state, schedule, ferry, { kind: "stage", stageId: "g1" });
    expect(step.conflict).toBeNull();
    expect(step.ops[0]).toMatchObject({ type: "upsert", collection: "bookings" });
    expect(value(step.ops[0])).toMatchObject({ id: "new", stageId: "g1", placeholder: false });
    expect(value(step.ops[1])).toMatchObject({
      id: "g1",
      bookingId: "new",
      mode: "ferry",
      departDay: "2026-05-03",
      departTime: "18:30",
      overnight: false,
    });
    // The plan never deletes a booking: taking the step back leaves it kept, unlinked.
    expect(step.undo[0]).toEqual({ type: "upsert", collection: "stages", value: state.stages[0] });
    expect(step.undo[1]).toMatchObject({
      type: "upsert",
      collection: "bookings",
      value: { id: "new", stageId: null },
    });
  });

  it("marks an overnight crossing", () => {
    const ferry = booking({ kind: "ferry", day: "2026-05-03", arrivalDay: "2026-05-04" });
    const step = assignBooking(state, schedule, ferry, { kind: "stage", stageId: "g1" });
    expect(value(step.ops[1]).overnight).toBe(true);
  });

  it("fills a placeholder on the journey and keeps its id", () => {
    const held: PlanState = {
      ...state,
      stages: state.stages.map((g) => (g.id === "g2" ? { ...g, bookingId: "bk-hold" } : g)),
    };
    const step = assignBooking(held, schedule, booking({ kind: "ferry" }), {
      kind: "stage",
      stageId: "g2",
    });
    expect(step.ops[0]).toMatchObject({ type: "replace_placeholder", placeholderId: "bk-hold" });
    expect(value(step.ops[1]).bookingId).toBe("bk-hold");
    expect(step.undo[1]).toEqual({
      type: "upsert",
      collection: "bookings",
      value: state.bookings[1],
    });
  });
});

describe("assignBooking to a night", () => {
  it("books the night and takes the stay's length from the dates", () => {
    const hotel = booking({ kind: "hotel", day: "2026-05-04", endDay: "2026-05-06" });
    const step = assignBooking(state, schedule, hotel, { kind: "night", stationId: "c" });
    expect(value(step.ops[1])).toMatchObject({
      id: "c",
      nights: 2,
      // Pinned even on the day it would start anyway: a booked stay never moves.
      pinnedDay: "2026-05-04",
      night: { kind: "booked", bookingId: "new" },
    });
  });

  it("pins the place to the ticket's day when it would start on another", () => {
    const hotel = booking({ kind: "hotel", day: "2026-05-05", endDay: "2026-05-06" });
    const step = assignBooking(state, schedule, hotel, { kind: "night", stationId: "c" });
    expect(value(step.ops[1]).pinnedDay).toBe("2026-05-05");
  });

  it("writes nothing when a fixed place later on is in the way", () => {
    const pinned: PlanState = {
      ...state,
      stations: state.stations.map((s) => (s.id === "c" ? { ...s, pinnedDay: "2026-05-04" } : s)),
    };
    // Gothenburg for three nights from the 3rd would leave on the 6th; Oslo is fixed on the 4th.
    const hotel = booking({ kind: "hotel", day: "2026-05-03", endDay: "2026-05-06" });
    const step = assignBooking(pinned, schedule, hotel, { kind: "night", stationId: "b" });
    expect(step).toEqual({ ops: [], undo: [], conflict: "Oslo" });
  });

  it("counts the day an overnight crossing takes", () => {
    const s: PlanState = {
      ...state,
      stations: state.stations.map((x) => (x.id === "c" ? { ...x, pinnedDay: "2026-05-05" } : x)),
      stages: state.stages.map((g) => (g.id === "g2" ? { ...g, overnight: true } : g)),
    };
    // Gothenburg two nights from the 3rd leaves on the 5th, the crossing lands on the 6th.
    const hotel = booking({ kind: "hotel", day: "2026-05-03", endDay: "2026-05-05" });
    expect(assignBooking(s, schedule, hotel, { kind: "night", stationId: "b" }).conflict).toBe(
      "Oslo"
    );
  });

  it("lets flexible places move along", () => {
    const hotel = booking({ kind: "hotel", day: "2026-05-03", endDay: "2026-05-06" });
    expect(
      assignBooking(state, schedule, hotel, { kind: "night", stationId: "b" }).conflict
    ).toBeNull();
  });
});

describe("other steps", () => {
  it("updates a booking read again and keeps its links and documents", () => {
    const again = booking({ amount: 210, documentIds: ["doc-2"] });
    const twin = { ...state.bookings[0], documentIds: ["doc-1"], stageId: "g1" };
    const s: PlanState = {
      ...state,
      stations: state.stations.map((x) =>
        x.id === "a" ? { ...x, night: { kind: "spontaneous" as const } } : x
      ),
      bookings: [twin, state.bookings[1]],
    };
    const step = updateBooking(s, schedule, "bk-booked", again);
    expect(value(step.ops[0])).toMatchObject({
      id: "bk-booked",
      amount: 210,
      stageId: "g1",
      documentIds: ["doc-1", "doc-2"],
    });
    expect(step.undo).toEqual([{ type: "upsert", collection: "bookings", value: twin }]);
  });

  it("moves the booked night along when a hotel booking is read again with new dates", () => {
    const step = updateBooking(
      state,
      schedule,
      "bk-booked",
      booking({ kind: "hotel", day: "2026-05-01", endDay: "2026-05-02" })
    );
    expect(value(step.ops[1])).toMatchObject({ id: "a", nights: 1, pinnedDay: "2026-05-01" });
    expect(step.undo[1]).toEqual({
      type: "upsert",
      collection: "bookings",
      value: state.bookings[0],
    });
  });

  it("keeps a booking without a row, with nothing to take back", () => {
    expect(keepBooking(booking({})).undo).toEqual([]);
  });
});
