import { describe, it, expect } from "vitest";
import { effectiveTripType, firstNightKind } from "../tripType";
import { routeState } from "../../route/__tests__/routeFixture";
import type { PlanState } from "../../../../lib/api/travplan";

const base = (patch: Partial<PlanState>): PlanState => ({
  ...routeState(),
  vehicle: null,
  ...patch,
});

describe("effectiveTripType", () => {
  it("takes the stored type first", () => {
    expect(
      effectiveTripType(base({ tripType: "cruise", vehicle: { kind: "motorhome" } as never }))
    ).toBe("cruise");
  });
  it("derives motorhome from a vehicle", () => {
    expect(effectiveTripType(base({ tripType: null, vehicle: { kind: "car" } as never }))).toBe(
      "motorhome"
    );
  });
  it("derives cruise from an onboard first night", () => {
    const s = base({ tripType: null });
    const stations = s.stations.map((x, i) =>
      i === 0 ? { ...x, night: { kind: "onboard" as const } } : x
    );
    expect(effectiveTripType({ ...s, stations })).toBe("cruise");
  });
  it("derives flight + hotel from a flight stage", () => {
    const s = base({ tripType: null });
    expect(
      effectiveTripType({ ...s, stages: s.stages.map((g) => ({ ...g, mode: "flight" as const })) })
    ).toBe("flight_hotel");
  });
  it("treats a missing field (older server) like null", () => {
    const s = base({});
    delete (s as Partial<PlanState>).tripType;
    expect(effectiveTripType({ ...s, stations: [], stages: [] })).toBe("other");
  });
});

describe("firstNightKind", () => {
  it("maps each type to its night", () => {
    expect(
      ["motorhome", "flight_hotel", "cruise", "other"].map((t) => firstNightKind(t as never))
    ).toEqual(["pitch", "idea", "onboard", "spontaneous"]);
  });
});
