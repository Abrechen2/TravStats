import { describe, expect, it } from "@jest/globals";
import { isMootGroup } from "../moot";

describe("isMootGroup (server-side, from the stored facts)", () => {
  it("exactly equal facts are moot", () => {
    expect(isMootGroup(["gate"], { gate: "A1" }, { gate: "A1" })).toBe(true);
  });
  it("a point under 100 m away is moot for both of its coordinates", () => {
    const here = { lat: 38.9, lon: -77.04 };
    const there = { lat: 38.90005, lon: -77.04 };
    expect(isMootGroup(["lat"], here, there)).toBe(true);
    expect(isMootGroup(["lon"], here, there)).toBe(true);
  });
  it("a point 300 m away is not moot", () => {
    expect(isMootGroup(["lat"], { lat: 38.9, lon: -77 }, { lat: 38.9027, lon: -77 })).toBe(false);
  });
  it("a house is moot only when the rest of it is equal", () => {
    const h = { lodging: { name: "Plaza", lat: 38.9, lon: -77 } };
    expect(
      isMootGroup(["lodging"], h, { lodging: { name: "Plaza", lat: 38.90003, lon: -77 } })
    ).toBe(true);
    expect(isMootGroup(["lodging"], h, { lodging: { name: "Plaza 2", lat: 38.9, lon: -77 } })).toBe(
      false
    );
  });
  it("a different text is never moot, however small", () => {
    expect(isMootGroup(["city"], { city: "Washington" }, { city: "Washington." })).toBe(false);
  });
});
