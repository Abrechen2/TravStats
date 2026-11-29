import { useEffect, useMemo, useState } from "react";
import MapGL, { Layer, Source, type MapLayerMouseEvent } from "react-map-gl/maplibre";
import type { StyleSpecification } from "maplibre-gl";
import type { Feature, FeatureCollection, Geometry } from "geojson";

import { InlineError, token } from "../ui";
import { useTranslation } from "../../hooks/useTranslation";
import { useCoarsePointer } from "../../hooks/useCoarsePointer";
import { loadWorldCountries } from "../../lib/geo/worldCountries";
import { logger } from "../../lib/logger";
import { formatDayLabel } from "../../lib/format";
import { shapeCode } from "../../pages/Track/countries/visitedCountries";
import { countryName } from "./countryName";
import { EVIDENCE_STATE_TOKEN, type CountryView, type EvidenceState } from "./passportView";
import { tokens } from "../../theme/tokens";

/**
 * The world map coloured by evidence (passport-weltbilanz): Besucht / Nur
 * Umstieg / Prüfen. Plain MapLibre with the country shapes the frontend ships
 * (`public/countries-110m.json`) — no basemap, no deck.gl, no third-party
 * request. Hover (or a tap on a touch screen) shows the country; a click (or
 * the tooltip's button) opens its details.
 */

const FILL_LAYER = "passport-countries-fill";
const STATES: readonly EvidenceState[] = ["visited", "transfer", "review"];

/**
 * A design token's current value; MapLibre cannot read CSS variables. The
 * fallback is the theme's own dark value, so a missing variable still paints.
 */
function cssToken(name: string): string {
  const fallback = (tokens.color as Record<string, string>)[name] ?? "rgb(128, 128, 128)";
  if (typeof document === "undefined") return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(`--ts-${name}`).trim();
  return v || fallback;
}

interface Hover {
  view: CountryView;
  x: number;
  y: number;
}

export default function PassportWorldMap({
  views,
  locale,
  onOpen,
  height = 420,
}: {
  views: readonly CountryView[];
  locale: string;
  onOpen: (view: CountryView) => void;
  height?: number;
}): JSX.Element {
  const { t } = useTranslation(["passport"]);
  const coarse = useCoarsePointer();
  const [world, setWorld] = useState<FeatureCollection<Geometry> | null>(null);
  const [failed, setFailed] = useState(false);
  const [hover, setHover] = useState<Hover | null>(null);

  useEffect(() => {
    let live = true;
    loadWorldCountries()
      .then((fc) => live && setWorld(fc))
      .catch((err: unknown) => {
        logger.warn("Passport world map shapes could not be loaded", err);
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, []);

  const byCode = useMemo(() => new Map(views.map((v) => [v.code, v])), [views]);
  const data = useMemo<FeatureCollection<Geometry>>(() => {
    const features: Feature<Geometry>[] = (world?.features ?? []).map((f) => {
      const code = shapeCode(f);
      return { ...f, properties: { code, state: (code && byCode.get(code)?.state) || "none" } };
    });
    return { type: "FeatureCollection", features };
  }, [world, byCode]);

  const colors = useMemo(
    () => ({
      visited: cssToken(EVIDENCE_STATE_TOKEN.visited),
      transfer: cssToken(EVIDENCE_STATE_TOKEN.transfer),
      review: cssToken(EVIDENCE_STATE_TOKEN.review),
      none: cssToken("tile"),
      line: cssToken("canvas"),
      sea: cssToken("surface2"),
    }),
    []
  );
  const style = useMemo<StyleSpecification>(
    () => ({
      version: 8,
      sources: {},
      layers: [{ id: "sea", type: "background", paint: { "background-color": colors.sea } }],
    }),
    [colors]
  );

  const viewAt = (e: MapLayerMouseEvent): CountryView | null => {
    const code = e.features?.[0]?.properties?.code;
    return typeof code === "string" ? (byCode.get(code) ?? null) : null;
  };
  const onMove = (e: MapLayerMouseEvent): void => {
    if (coarse) return;
    const view = viewAt(e);
    setHover(view ? { view, x: e.point.x, y: e.point.y } : null);
  };
  const onClick = (e: MapLayerMouseEvent): void => {
    const view = viewAt(e);
    if (!view) return setHover(null);
    // A finger has no hover: the first tap shows the country, its button opens it.
    if (coarse) setHover({ view, x: e.point.x, y: e.point.y });
    else onOpen(view);
  };

  const date = (d: string | null) =>
    d ? formatDayLabel(d, { day: "numeric", month: "short", year: "numeric" }, locale) : "—";

  return (
    <div>
      <ul
        className="flex flex-wrap gap-x-4 gap-y-1 mb-3 text-xs"
        aria-label={t("passport:map.legendLabel")}
      >
        {STATES.map((s) => (
          <li key={s} className="flex items-center gap-1.5" style={{ color: token("muted") }}>
            <span
              aria-hidden="true"
              className="inline-block w-3 h-3 rounded-sm"
              style={{ background: token(EVIDENCE_STATE_TOKEN[s]) }}
            />
            {t(`passport:map.legend.${s}`)}
          </li>
        ))}
      </ul>
      {failed ? (
        <InlineError tone="warning">{t("passport:map.loadError")}</InlineError>
      ) : (
        <div
          className="relative rounded-xl overflow-hidden"
          style={{ height, background: colors.sea }}
          aria-label={t("passport:map.ariaLabel")}
          role="region"
          data-testid="passport-world-map"
        >
          <MapGL
            initialViewState={{ longitude: 12, latitude: 25, zoom: 0.8 }}
            mapStyle={style}
            style={{ position: "absolute", inset: "0" }}
            interactiveLayerIds={[FILL_LAYER]}
            onMouseMove={onMove}
            onMouseLeave={(): void => setHover(null)}
            onClick={onClick}
            onError={(e): void => {
              logger.warn("Passport world map failed", e.error);
              setFailed(true);
            }}
            dragRotate={false}
            pitchWithRotate={false}
            renderWorldCopies={false}
            attributionControl={false}
            cursor={hover ? "pointer" : "grab"}
          >
            <Source id="passport-countries" type="geojson" data={data}>
              <Layer
                id={FILL_LAYER}
                type="fill"
                paint={{
                  "fill-color": [
                    "match",
                    ["get", "state"],
                    "visited",
                    colors.visited,
                    "transfer",
                    colors.transfer,
                    "review",
                    colors.review,
                    colors.none,
                  ],
                  "fill-opacity": ["match", ["get", "state"], "none", 1, 0.85],
                }}
              />
              <Layer
                id="passport-countries-line"
                type="line"
                paint={{ "line-color": colors.line, "line-width": 0.6 }}
              />
            </Source>
          </MapGL>
          {hover && (
            <div
              role="status"
              className="absolute z-10 rounded-lg border px-3 py-2 text-xs shadow-sm"
              style={{
                left: hover.x > 300 ? hover.x - 272 : hover.x + 12,
                top: hover.y + 12,
                maxWidth: 260,
                background: token("surface"),
                borderColor: token("border"),
                color: token("text"),
                pointerEvents: coarse ? "auto" : "none",
              }}
            >
              <p className="font-semibold text-sm">{countryName(hover.view.code, locale)}</p>
              <p style={{ color: token("muted") }}>
                {hover.view.uncertain
                  ? t("passport:countries.visitUncertain")
                  : t(`passport:map.legend.${hover.view.state}`)}
                {" · "}
                {t("passport:map.days", { count: hover.view.days })}
              </p>
              <p style={{ color: token("muted") }}>
                {t("passport:map.firstLast", {
                  first: date(hover.view.firstDate),
                  last: date(hover.view.lastDate),
                })}
              </p>
              <p style={{ color: token("muted") }}>
                {hover.view.kinds.map((k) => t(`passport:kinds.${k}`)).join(" · ")}
              </p>
              {coarse && (
                <button
                  type="button"
                  className="mt-2 min-h-[44px] w-full rounded-lg border text-sm font-semibold"
                  style={{ borderColor: token("border-button") }}
                  onClick={(): void => onOpen(hover.view)}
                >
                  {t("passport:map.open")}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
