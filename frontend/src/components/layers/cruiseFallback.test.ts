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
it("omits a direct fallback from the flat map and arrows", () =>
  expect(buildCruiseArcs([cruise], map)).toEqual([]));
it("omits a direct fallback from the trip map", () =>
  expect(buildTripCruisePaths([cruise], map, config)).toEqual([]));
it("omits a direct fallback from the globe", () =>
  expect(
    buildCruisePaths([cruise], map, new Map(), config, {
      mode: "off",
      current: null,
      filterStart: null,
      filterEnd: null,
    })
  ).toEqual([]));

it("offers an unrouted leg as a pickable dashed guide only in the editor", () => {
  const layers = (editMode: boolean) =>
    buildCruiseRouteLayers({
      cruise,
      geometryMap: map,
      zoom: 5,
      editMode,
      hasEditingLeg: false,
      editorState: null,
      onEditorInsert: () => {},
      clickBelongsToAnotherLeg: () => false,
    });
  const guide = (editMode: boolean) => layers(editMode).find((l) => l.id === "route-editor-chords");
  expect(guide(false)).toBeUndefined();
  expect(guide(true)?.props).toMatchObject({ pickable: true, getDashArray: [4, 3] });
  expect(layers(true).some((l) => l.id === "cruise-arc-arrows")).toBe(false);
});
