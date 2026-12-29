import { buildCruiseRouteLayers } from "../Cruise/routeMapLayers";
import { it, expect } from "vitest";
import { buildCruiseArcs } from "./cruiseArcsLayer";
import { buildTripCruisePaths } from "../Trips/tripCruisePaths";
import { buildCruisePaths } from "../Globe/cruisePathData";
import { DEFAULT_CRUISE_COLOR_CONFIG as config } from "../../lib/cruiseColor";
import type { Cruise } from "../../types";
import type { CruiseRouteFeatureCollection } from "../../lib/api/cruise";
const cruise = { id: "test", stops: [], status: "completed" } as unknown as Cruise;
const fc: CruiseRouteFeatureCollection = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [3, 45],
          [1, 40],
        ],
      },
      properties: {
        fromPortId: 1,
        toPortId: 2,
        geometrySource: "chord",
        method: "direct",
        routed: false,
      },
    },
  ],
};
const map = new Map([[cruise.id, fc]]);
it("draws a direct fallback on the flat map", () =>
  expect(buildCruiseArcs([cruise], map)).toMatchObject([
    { path: fc.features[0].geometry.coordinates },
  ]));
it("draws a direct fallback on the trip map", () =>
  expect(buildTripCruisePaths([cruise], map, config)).toMatchObject([
    { path: fc.features[0].geometry.coordinates },
  ]));
it("draws a direct fallback on the globe", () =>
  expect(
    buildCruisePaths([cruise], map, new Map(), config, {
      mode: "off",
      current: null,
      filterStart: null,
      filterEnd: null,
    })
  ).toMatchObject([{ path: fc.features[0].geometry.coordinates }]));

it("draws one pickable dashed chord without sailing arrows, also in the editor", () => {
  const layers = (hasEditingLeg: boolean) =>
    buildCruiseRouteLayers({
      cruise,
      geometryMap: map,
      zoom: 5,
      hasEditingLeg,
      editorState: null,
      onEditorInsert: () => {},
      clickBelongsToAnotherLeg: () => false,
    });
  for (const editMode of [false, true]) {
    const result = layers(editMode);
    const arc = result.find((l) => l.id === "cruise-arcs");
    expect(arc?.props.pickable).toBe(true);
    const { data, getDashArray } = arc?.props as unknown as {
      data: unknown[];
      getDashArray: (row: unknown) => number[];
    };
    expect(data).toHaveLength(1);
    expect(getDashArray(data[0])).toEqual([4, 3]);
    expect(result.some((l) => l.id === "cruise-arc-arrows" || l.id === "route-editor-chords")).toBe(
      false
    );
  }
});
