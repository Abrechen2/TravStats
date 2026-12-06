import { BOARDING_WINDOW_MS, TO_AIRPORT_WINDOW_MS, flightPhase } from "../flightPhase";

const DEP = "2026-12-10T10:00:00.000Z";
const ARR = "2026-12-10T19:00:00.000Z";
const at = (iso: string) => Date.parse(iso);

describe("flightPhase", () => {
  const base = { status: "scheduled", departureAt: DEP, arrivalAt: ARR };

  it("is scheduled well before departure, toAirport from 3 h out, boarding inside 45 min", () => {
    expect(flightPhase(base, at(DEP) - TO_AIRPORT_WINDOW_MS - 1)).toBe("scheduled");
    expect(flightPhase(base, at(DEP) - TO_AIRPORT_WINDOW_MS)).toBe("toAirport");
    expect(flightPhase(base, at(DEP) - BOARDING_WINDOW_MS - 1)).toBe("toAirport");
    expect(flightPhase(base, at(DEP) - BOARDING_WINDOW_MS)).toBe("boarding");
    expect(flightPhase(base, at(DEP) - 1)).toBe("boarding");
  });

  it("is airborne from departure until the arrival instant, landed from then on", () => {
    expect(flightPhase(base, at(DEP))).toBe("airborne");
    expect(flightPhase(base, at(ARR) - 1)).toBe("airborne");
    expect(flightPhase(base, at(ARR))).toBe("landed");
  });

  it("prefers reported wheels-up and wheels-down over the schedule", () => {
    const late = { ...base, runwayDepartureAt: "2026-12-10T14:30:00.000Z" };
    expect(flightPhase(late, at("2026-12-10T10:30:00.000Z"))).toBe("scheduled");
    const early = { ...base, runwayArrivalAt: "2026-12-10T17:00:00.000Z" };
    expect(flightPhase(early, at("2026-12-10T17:30:00.000Z"))).toBe("landed");
  });

  it("lets a cancelled status win over every instant", () => {
    expect(flightPhase({ ...base, status: "cancelled" }, at(DEP) + 1)).toBe("cancelled");
  });

  it("abstains instead of guessing: no departure instant, or departed with no arrival", () => {
    expect(flightPhase({ ...base, departureAt: null }, at(DEP))).toBeNull();
    expect(flightPhase({ ...base, arrivalAt: null }, at(DEP) + 1)).toBeNull();
    // Before departure the missing arrival does not matter.
    expect(flightPhase({ ...base, arrivalAt: null }, at(DEP) - 4 * 3_600_000)).toBe("scheduled");
  });
});
