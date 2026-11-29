import { describe, expect, it, vi } from "vitest";
import type { TrackPoint, TravTrackDayEntry } from "../../../../lib/api/travtrack";
import { buildTrackLayers, dayAnchors, type TrackLayerInput } from "../trackMapLayers";
import { TRACK_LAYERS } from "../trackMapPrefs";
import { dayEnds, symbolIcon, symbolOfEntry } from "../trackMapSymbols";

vi.mock("../../../../components/layers/emojiSprite", () => ({
  emojiSprite: (glyph: string) => ({
    id: `emoji:${glyph}`,
    url: "data:image/png;base64,AA",
    width: 44,
    height: 44,
    anchorY: 44,
    mask: false,
  }),
}));

/**
 * The Track map's symbols (owner, 2026-11-29): a known place reads as what it is, the day's
 * ends as flags, a photo as a camera, an unknown stop as the plain dot.
 */
const t = (key: string) => key;
const entry = (over: Partial<TravTrackDayEntry>): TravTrackDayEntry => ({
  kind: "poi",
  id: "x",
  label: "Ort",
  href: null,
  anchor: { lat: 47.2572, lon: 11.3234 },
  unlabelled: false,
  fromMs: 0,
  untilMs: 1,
  ...over,
});
const seg = (from: number): TrackPoint[] => [
  [from, 47.1, 11.1, 5],
  [from + 60_000, 47.2, 11.2, 5],
];

describe("track map symbols", () => {
  it("picks one symbol per kind: bed, house, station, category pin, list icon; anything else stays a dot", () => {
    expect(symbolOfEntry(entry({ kind: "lodging" }))?.symbol).toBe("lodging");
    expect(symbolOfEntry(entry({ kind: "home" }))?.symbol).toBe("home");
    expect(symbolOfEntry(entry({ kind: "rail" }))?.symbol).toBe("station");
    expect(symbolOfEntry(entry({ kind: "ferry" }))?.symbol).toBe("station");
    expect(symbolOfEntry(entry({ symbol: { category: "museum", listIcon: null } }))).toEqual({
      symbol: "visit",
      category: "museum",
    });
    expect(symbolOfEntry(entry({ symbol: { category: "restaurant", listIcon: "🍔" } }))).toEqual({
      symbol: "list",
      glyph: "🍔",
      category: "restaurant",
    });
    expect(symbolOfEntry(entry({ kind: "suggestion", suggestion: "stay" }))).toBeNull();
    expect(symbolOfEntry(entry({ kind: "flight" }))).toBeNull();
  });

  it("draws a list's place with the list's own glyph and a visit with its category's pin", () => {
    expect(symbolIcon({ symbol: "list", glyph: "🍔" }).id).toBe("emoji:🍔");
    const museum = symbolIcon({ symbol: "visit", category: "museum" });
    const other = symbolIcon({ symbol: "visit", category: "restaurant" });
    expect(museum.id).not.toBe(other.id);
    expect(museum.url.startsWith("data:image/svg+xml")).toBe(true);
    expect(symbolIcon({ symbol: "photo" }).id).toBe("track:photo");
  });

  it("flags the day's first and last drawn fix, across the day's stretches", () => {
    const ends = dayEnds([[], seg(0), seg(600_000)]);
    expect(ends?.start[0]).toBe(0);
    expect(ends?.finish[0]).toBe(660_000);
    expect(dayEnds([])).toBeNull();
    const anchors = dayAnchors({ context: [], segments: [seg(0)] }, t);
    expect(anchors.map((a) => [a.of?.symbol, a.group])).toEqual([
      ["start", "ends"],
      ["finish", "ends"],
    ]);
  });

  it("puts symbols on the map as icon layers and the photos as cameras; the plain dots stay", () => {
    const anchors = dayAnchors(
      {
        context: [
          entry({ kind: "lodging", label: "Hotel" }),
          entry({ symbol: { category: "restaurant", listIcon: "🍔" } }),
          entry({ kind: "suggestion", suggestion: "stay" }),
        ],
        segments: [seg(0)],
      },
      t
    );
    const input: TrackLayerInput = {
      layers: Object.fromEntries(TRACK_LAYERS.map((id) => [id, true])) as TrackLayerInput["layers"],
      color: "speed",
      opacity: 0.8,
      lines: [],
      segments: [seg(0)],
      points: [],
      anchors,
      replay: [],
      onPoint: vi.fn(),
      photos: [{ lat: 47.15, lon: 11.15 } as TrackLayerInput["photos"][number]],
      onPhoto: vi.fn(),
      countries: [],
    };
    const layers = buildTrackLayers(input);
    const byId = new Map(layers.map((l) => [l.id, l]));
    expect(byId.get("track-visit-symbols")?.props.data).toHaveLength(2);
    expect(byId.get("track-visits")?.props.data).toHaveLength(1);
    expect(byId.get("track-ends")?.props.data).toHaveLength(2);
    expect(byId.get("track-photos")?.constructor.name).toBe("IconLayer");
  });
});
