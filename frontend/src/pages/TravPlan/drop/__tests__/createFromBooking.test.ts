import { describe, it, expect } from "vitest";
import { canCreateNight, createNight } from "../createFromBooking";
import { place, routePlan } from "../../route/__tests__/routeFixture";
import type { PlanBooking, PlanStation } from "../../../../lib/api/travplan";
import type { Step } from "../assignBooking";

const plan = routePlan();
const hotel = (over: Partial<PlanBooking> = {}): PlanBooking => ({
  ...plan.state.bookings[0],
  id: "h1",
  kind: "hotel",
  title: "Hotel Bergen",
  place: "Bergen",
  day: "2026-05-08",
  endDay: "2026-05-10",
  stageId: null,
  ...over,
});
const bergen = place("Bergen", 60.39, 5.32);
const made = (...args: Parameters<typeof createNight>) => createNight(...args) as Step;

describe("createNight", () => {
  it("writes the booking first and a booked night on its dates at its place", () => {
    const step = made(plan.state, plan.schedule, hotel(), bergen, "2026-05-12");
    expect(step.ops[0]).toMatchObject({
      type: "upsert",
      collection: "bookings",
      value: { id: "h1", placeholder: false },
    });
    const station = step.ops.find(
      (op) => op.type === "upsert" && op.collection === "stations"
    ) as unknown as { value: PlanStation };
    expect(station.value).toMatchObject({
      title: "Bergen",
      nights: 2,
      pinnedDay: "2026-05-08",
      night: { kind: "booked", bookingId: "h1" },
    });
  });

  it("takes one night when the booking names no end", () => {
    const step = made(plan.state, plan.schedule, hotel({ endDay: null }), bergen, "2026-05-12");
    const station = step.ops.find(
      (op) => op.type === "upsert" && op.collection === "stations"
    ) as unknown as { value: PlanStation };
    expect(station.value.nights).toBe(1);
  });
});

describe("createNight refuses", () => {
  it("a stay that runs past the trip's last day, instead of cutting it short", () => {
    expect(
      createNight(plan.state, plan.schedule, hotel({ endDay: "2026-05-14" }), bergen, "2026-05-12")
    ).toEqual({ refused: "pastEnd", lastDay: "2026-05-12" });
  });

  it("a stay on the nights of a booked place, naming it", () => {
    expect(
      createNight(
        plan.state,
        plan.schedule,
        hotel({ day: "2026-05-02", endDay: "2026-05-04" }),
        bergen,
        "2026-05-12"
      )
    ).toEqual({ refused: "taken", place: "Kiel" });
  });
});

describe("canCreateNight", () => {
  it("offers a new night only for a dated lodging booking", () => {
    expect(canCreateNight(hotel())).toBe(true);
    expect(canCreateNight(hotel({ day: null }))).toBe(false);
    expect(canCreateNight(hotel({ kind: "ferry" }))).toBe(false);
  });
});
