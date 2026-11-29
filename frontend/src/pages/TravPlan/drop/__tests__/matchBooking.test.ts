import { describe, it, expect } from "vitest";
import { matchBooking, samePlace } from "../matchBooking";
import { routePlan } from "../../route/__tests__/routeFixture";
import type { PlanBooking } from "../../../../lib/api/travplan";

// Kiel (05-01 → 05-03, booked bk-booked) → g1 → Gothenburg (05-03 → 05-04) → g2 → Oslo (05-04 → 05-07).
const { state, schedule } = routePlan();
const booking = (over: Partial<PlanBooking>): PlanBooking => ({
  ...state.bookings[0],
  id: "new",
  reference: null,
  kind: "hotel",
  title: "",
  place: "",
  day: null,
  endDay: null,
  originPlace: "",
  ...over,
});

describe("matchBooking", () => {
  it("puts a ferry on the journey with its day and both ports", () => {
    const ferry = booking({
      kind: "ferry",
      day: "2026-05-03",
      originPlace: "Kiel",
      place: "Göteborg / Gothenburg",
    });
    expect(matchBooking(state, schedule, ferry)).toEqual({
      kind: "sure",
      match: { target: { kind: "stage", stageId: "g1" }, score: 7 },
    });
  });

  it("puts a hotel on the night that starts on its check-in in its town", () => {
    const hotel = booking({ day: "2026-05-04", endDay: "2026-05-07", place: "Oslo" });
    const verdict = matchBooking(state, schedule, hotel);
    expect(verdict.kind).toBe("sure");
    expect(verdict.kind === "sure" && verdict.match.target).toEqual({
      kind: "night",
      stationId: "c",
    });
  });

  it("asks when only the day fits", () => {
    const verdict = matchBooking(state, schedule, booking({ day: "2026-05-04" }));
    expect(verdict.kind).toBe("ask");
    expect(verdict.kind === "ask" && verdict.best.target).toEqual({
      kind: "night",
      stationId: "c",
    });
  });

  it("takes the row it was dropped on as the answer when the day fits too", () => {
    const verdict = matchBooking(state, schedule, booking({ day: "2026-05-04" }), {
      kind: "night",
      stationId: "c",
    });
    expect(verdict.kind).toBe("sure");
  });

  it("never lets a drop outweigh a date that does not fit", () => {
    const verdict = matchBooking(state, schedule, booking({ day: "2026-06-20", place: "Oslo" }), {
      kind: "night",
      stationId: "c",
    });
    expect(verdict.kind).toBe("none");
  });

  it("skips a night that already holds a real booking", () => {
    const verdict = matchBooking(state, schedule, booking({ day: "2026-05-01", place: "Kiel" }));
    expect(verdict.kind).toBe("none");
  });

  it("knows a booking it already has by its reference, day and places", () => {
    const again = booking({
      reference: " stena-9 ",
      day: "2026-05-03",
      place: "Gothenburg",
      originPlace: undefined,
    });
    expect(matchBooking(state, schedule, again)).toEqual({
      kind: "duplicate",
      bookingId: "bk-booked",
    });
  });

  it("takes a return leg under the same reference as a booking of its own", () => {
    const back = booking({ kind: "ferry", reference: "STENA-9", day: "2026-05-07", place: "Kiel" });
    expect(matchBooking(state, schedule, back).kind).not.toBe("duplicate");
  });
});

describe("samePlace", () => {
  const station = state.stations[2];
  it("matches across accents and inside longer names", () => {
    expect(samePlace(["Hotel Oslo Sentrum"], station)).toBe(true);
    expect(samePlace(["ÓSLO"], station)).toBe(true);
  });
  it("ignores names too short to mean anything", () => {
    expect(samePlace(["Os", ""], station)).toBe(false);
  });
});
