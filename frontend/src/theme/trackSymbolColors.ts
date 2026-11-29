/**
 * The colours behind the TravTrack day-map symbols (`pages/Track/map/trackMapSymbols.ts`). They are
 * baked into sprite images, so they are plain hex, kept here where the design warden allows
 * literals; fixed because the map is dark in both themes.
 */
export const TRACK_SYMBOL_FILL = {
  start: "#2f9e5b",
  lodging: "#7c5cd6",
  home: "#4b8bd8",
  visit: "#5ec2b2",
  station: "#d0704a",
  photo: "#f0a947",
} as const;

/** The dark outline around every symbol, so it reads on a light tile too. */
export const TRACK_SYMBOL_OUTLINE = "#0b0d10";
