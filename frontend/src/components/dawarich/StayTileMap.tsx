import { Suspense, lazy } from "react";
import type { JSX } from "react";
import { useInView } from "../../hooks/useInView";
import { useTranslation } from "../../hooks/useTranslation";
import WebGLGuard from "../map/WebGLGuard";

const SectionMap = lazy(() => import("../inbox/track/SectionMap"));

const RING_M = 60;
const NO_TRACK: never[] = [];

/** Where the stop was, as a small picture. Mounted only while on screen: WebGL contexts are few. */
export default function StayTileMap({ lat, lon }: { lat: number; lon: number }): JSX.Element {
  const { t } = useTranslation(["trips"]);
  const { ref, inView } = useInView<HTMLDivElement>();
  return (
    <div ref={ref} className="h-28 overflow-hidden rounded-xl bg-(--ts-tile)">
      {inView && (
        <Suspense fallback={null}>
          <WebGLGuard>
            <SectionMap
              stretches={NO_TRACK}
              ring={{ lat, lon, radiusM: RING_M }}
              label={t("trips:dawarichStays.tile.map")}
              height="h-28"
              maxZoom={15}
            />
          </WebGLGuard>
        </Suspense>
      )}
    </div>
  );
}
