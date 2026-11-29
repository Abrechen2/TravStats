import { describe, it, expect } from "vitest";
import { dragTarget, markerGroups } from "../RouteMap";
import { place, routeState } from "./routeFixture";
import { newStation } from "../routeModel";

describe("markerGroups", () => {
  it("draws a place the route returns to as one marker carrying both numbers", () => {
    const palermo = place("Palermo", 38.1157, 13.3615);
    const stations = [
      newStation(place("Genova", 44.4, 8.9)),
      newStation(palermo),
      newStation(place("Cefalù", 38.04, 14.02)),
      newStation({ ...palermo, lat: 38.1158 }),
    ];
    expect(markerGroups(stations).map((g) => [g.station.title, g.numbers])).toEqual([
      ["Genova", [1]],
      ["Palermo", [2, 4]],
      ["Cefalù", [3]],
    ]);
  });
});

describe("dragTarget", () => {
  const stations = routeState().stations;
  const notFirst = (s: { id: string }) => s.id !== "a";
  it("drags the first stay of a marker that may move", () => {
    expect(dragTarget(stations, [1, 2], null, notFirst)?.id).toBe("b");
  });
  it("prefers the stay being looked at", () => {
    expect(dragTarget(stations, [2, 3], "c", notFirst)?.id).toBe("c");
  });
  it("drags nothing when no stay of the marker may move", () => {
    expect(dragTarget(stations, [1], null, notFirst)).toBeNull();
    expect(dragTarget(stations, [2], null, undefined)).toBeNull();
  });
});
