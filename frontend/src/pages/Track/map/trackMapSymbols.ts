import type { TrackPoint, TravTrackDayEntry } from "../../../lib/api/travtrack";
import { LUCIDE, type IconElement, type IconName } from "../../../components/ui/icons/lucide";
import { emojiSprite } from "../../../components/layers/emojiSprite";
import { PLACE_CATEGORY_ICONS, isPlaceCategory } from "../../../shared/placeCategories";
import { TRACK_SYMBOL_FILL, TRACK_SYMBOL_OUTLINE } from "../../../theme/trackSymbolColors";

/**
 * The Track map's symbols (owner, 2026-11-29): a known place reads as what it is — the night's
 * lodging a bed, a place visit a pin with its category, a station a train, a smart list's place
 * the list's own icon (the McDonald's glyph) — the day's first and last fix a start and a finish
 * flag (as Dawarich draws them), a photo a camera. An unknown stop stays the plain dot it was.
 *
 * Drawn by deck.gl's `IconLayer` from self-made SVG data URLs (Lucide paths, the vendored set),
 * never through a font: the place-pins layer measured that a text atlas renders a colour glyph as
 * a black box. A list's emoji goes through `emojiSprite`, the canvas raster that layer uses.
 */
export type TrackSymbol =
  "start" | "finish" | "lodging" | "home" | "visit" | "list" | "station" | "photo";

/** The order the legend lists them in. */
export const LEGEND_SYMBOLS: readonly TrackSymbol[] = [
  "start",
  "finish",
  "lodging",
  "home",
  "visit",
  "list",
  "station",
  "photo",
];

const STATION_KINDS = new Set(["rail", "bus", "ferry"]);

export interface SymbolOf {
  symbol: TrackSymbol;
  /** A place visit's category (the pin's icon). */
  category?: string;
  /** A smart list's chosen icon. */
  glyph?: string;
}

/** What a day entry is drawn as; null keeps the plain dot. */
export function symbolOfEntry(entry: TravTrackDayEntry): SymbolOf | null {
  if (entry.kind === "lodging") return { symbol: "lodging" };
  if (entry.kind === "home") return { symbol: "home" };
  if (STATION_KINDS.has(entry.kind)) return { symbol: "station" };
  if (entry.kind === "poi") {
    const glyph = entry.symbol?.listIcon?.trim();
    if (glyph) return { symbol: "list", glyph, category: entry.symbol?.category };
    return { symbol: "visit", category: entry.symbol?.category };
  }
  return null;
}

/** The day's first and last drawn fix, or nothing for a day without points. */
export function dayEnds(
  segments: readonly TrackPoint[][]
): { start: TrackPoint; finish: TrackPoint } | null {
  const drawn = segments.filter((s) => s.length > 0);
  if (drawn.length === 0) return null;
  const last = drawn[drawn.length - 1];
  return { start: drawn[0][0], finish: last[last.length - 1] };
}

/** A day entry that says the user was at home: a home stay, or a silence spent at the home place. */
export const isHomeEntry = (e: TravTrackDayEntry): boolean =>
  e.anchor !== null && (e.kind === "home" || (e.kind === "stationary" && e.id === "home"));

/** A home presence this near the first or last drawn fix still counts as the day beginning or ending there. */
const HOME_EDGE_MS = 60 * 60 * 1000;

/**
 * Where the day began and ended, from what is known (owner, 2026-11-29): a home entry reaching
 * the first drawn fix (or ending right before it) means the day started at home, one reaching the
 * last fix means it ended there. The home position is the entry's own anchor, never a route vertex.
 */
export function dayHomeEnds(
  context: readonly TravTrackDayEntry[],
  ends: { start: TrackPoint; finish: TrackPoint } | null
): { start: { lat: number; lon: number } | null; finish: { lat: number; lon: number } | null } {
  const homes = context.filter(isHomeEntry);
  if (!ends) return { start: null, finish: null };
  const at = (e: TravTrackDayEntry) => ({ lat: e.anchor!.lat, lon: e.anchor!.lon });
  const start = homes.find(
    (e) => e.fromMs <= ends.start[0] && e.untilMs + HOME_EDGE_MS >= ends.start[0]
  );
  const finish = homes.find(
    (e) => e.untilMs >= ends.finish[0] && e.fromMs - HOME_EDGE_MS <= ends.finish[0]
  );
  return { start: start ? at(start) : null, finish: finish ? at(finish) : null };
}

/** The colours behind each symbol (`theme/trackSymbolColors.ts`). */
const FILL: Record<Exclude<TrackSymbol, "finish" | "list">, string> = TRACK_SYMBOL_FILL;

const ICON: Record<"lodging" | "home" | "station" | "photo", IconName> = {
  lodging: "bed",
  home: "house",
  station: "train-front",
  photo: "camera",
};

const attrs = (a: Readonly<Record<string, string>>): string =>
  Object.entries(a)
    .map(([k, v]) => `${k}="${v.replace(/"/g, "&quot;")}"`)
    .join(" ");

const elements = (els: readonly IconElement[]): string =>
  els.map(([tag, a]) => `<${tag} ${attrs(a)}/>`).join("");

/** A Lucide icon in white, 24-unit box, moved and scaled into place. */
const glyphOf = (name: IconName, x: number, y: number, size: number): string =>
  `<g transform="translate(${x} ${y}) scale(${size / 24})" fill="none" stroke="#fff" ` +
  `stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${elements(LUCIDE[name])}</g>`;

const svgUrl = (w: number, h: number, body: string): string =>
  `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`
  )}`;

const badge = (fill: string, icon: IconName): string =>
  svgUrl(
    32,
    32,
    `<circle cx="16" cy="16" r="14" fill="${fill}" stroke="${TRACK_SYMBOL_OUTLINE}" stroke-width="2"/>` +
      glyphOf(icon, 8, 8, 16)
  );

const pin = (fill: string, icon: IconName): string =>
  svgUrl(
    32,
    40,
    `<path d="M16 39C16 39 3 24 3 15a13 13 0 0 1 26 0c0 9-13 24-13 24z" fill="${fill}" ` +
      `stroke="${TRACK_SYMBOL_OUTLINE}" stroke-width="2"/>` +
      glyphOf(icon, 8, 7, 16)
  );

const POLE = `<path d="M7 38V4" stroke="${TRACK_SYMBOL_OUTLINE}" stroke-width="4" stroke-linecap="round"/><path d="M7 38V4" stroke="#fff" stroke-width="2" stroke-linecap="round"/>`;

const startFlag = (): string =>
  svgUrl(
    32,
    40,
    POLE +
      `<path d="M8 5h20l-5 7 5 7H8z" fill="${FILL.start}" stroke="${TRACK_SYMBOL_OUTLINE}" stroke-width="1.5"/>`
  );

/** The chequered finish flag: four by three squares. */
const finishFlag = (): string => {
  const squares: string[] = [];
  for (let row = 0; row < 3; row++)
    for (let col = 0; col < 4; col++)
      squares.push(
        `<rect x="${8 + col * 5}" y="${5 + row * 5}" width="5" height="5" fill="${(row + col) % 2 ? "#111" : "#fff"}"/>`
      );
  return svgUrl(
    32,
    40,
    POLE +
      squares.join("") +
      `<rect x="8" y="5" width="20" height="15" fill="none" stroke="${TRACK_SYMBOL_OUTLINE}" stroke-width="1.5"/>`
  );
};

export interface SymbolIcon {
  id: string;
  url: string;
  width: number;
  height: number;
  anchorY: number;
  mask: false;
}

const cache = new Map<string, SymbolIcon>();

function made(id: string, url: string, width: number, height: number, tip: boolean): SymbolIcon {
  const hit = cache.get(id);
  if (hit) return hit;
  // A pin and a flag stand on their point; a badge is centred on it.
  const icon = { id, url, width, height, anchorY: tip ? height : height / 2, mask: false as const };
  cache.set(id, icon);
  return icon;
}

const categoryIcon = (category: string | undefined): IconName =>
  category && isPlaceCategory(category) ? PLACE_CATEGORY_ICONS[category] : "map-pin";

/** The icon descriptor deck.gl packs into its atlas for one symbol. */
export function symbolIcon(of: SymbolOf): SymbolIcon {
  switch (of.symbol) {
    case "start":
      return made("track:start", startFlag(), 32, 40, true);
    case "finish":
      return made("track:finish", finishFlag(), 32, 40, true);
    case "list": {
      const sprite = of.glyph ? emojiSprite(of.glyph) : null;
      // A glyph this browser cannot raster falls back to the visit's pin, never to nothing.
      if (sprite) return sprite;
      return symbolIcon({ symbol: "visit", category: of.category });
    }
    case "visit": {
      const icon = categoryIcon(of.category);
      return made(`track:visit:${icon}`, pin(FILL.visit, icon), 32, 40, true);
    }
    default:
      return made(`track:${of.symbol}`, badge(FILL[of.symbol], ICON[of.symbol]), 32, 32, false);
  }
}

/** The legend's picture of a symbol: the same drawing the map uses (a list's is its own glyph). */
export function legendIcon(symbol: Exclude<TrackSymbol, "list">): string {
  return symbolIcon({ symbol }).url;
}
