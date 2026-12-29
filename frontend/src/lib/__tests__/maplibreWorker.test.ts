import { describe, expect, it } from "vitest";
import { preProcessFile } from "typescript";
import source from "maplibre-gl/dist/maplibre-gl-worker.mjs?raw";

describe("MapLibre GeoJSON worker", () => {
  it("can be shipped byte-for-byte without losing imports to sibling chunks", () => {
    expect(source).toContain("MapLibre GL JS");
    expect(preProcessFile(source, true, true).importedFiles).toEqual([]);
  });
});
