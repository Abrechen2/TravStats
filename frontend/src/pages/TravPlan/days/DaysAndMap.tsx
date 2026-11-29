import { lazy, Suspense, useState, useSyncExternalStore } from "react";
import { EmptyState } from "../../../components/ui";
import { useTranslation } from "../../../hooks/useTranslation";
import { probeWebGL2 } from "../../../lib/webgl2";
import type { PlanCtx } from "../planContext";
import { buildDayPlan } from "./dayPlan";
import { DayPlanSection } from "./DayPlanSection";
import { isHome } from "../route/routeModel";

const RouteMap = lazy(() => import("../route/RouteMap"));

/** Tailwind's `lg`: from here the map stands beside the days instead of above them. */
const LG = "64rem",
  SIDE_BY_SIDE = `(min-width: ${LG})`;
const subscribe = (change: () => void) => {
  const query = window.matchMedia?.(SIDE_BY_SIDE);
  query?.addEventListener("change", change);
  return () => query?.removeEventListener("change", change);
};
const sideBySide = () => window.matchMedia?.(SIDE_BY_SIDE).matches ?? false;

/**
 * The landing screen (spec 2026-11-28 §4.3): the days beside the map on a landscape iPad, the
 * map above the days in portrait. A day and its night's marker point at each other: picking the
 * night of a day rings its marker, tapping a marker brings its first day into view.
 */
export function DaysAndMap({ ctx }: { ctx: PlanCtx }) {
  const { t } = useTranslation("travplan"),
    { state, plan, days } = ctx,
    // A tapped marker is the place looked at; a picked day stands for its night.
    [selected, setSelected] = useState<{ day: string; stationId: string | null } | null>(null),
    rows = buildDayPlan(state, plan.schedule, days).days,
    selectedDay = selected?.day ?? null,
    selectedId = selected?.stationId ?? rows.find((r) => r.day === selectedDay)?.night?.id ?? null,
    handed = new Set(state.stationLinks.map((l) => l.stationId)),
    beside = useSyncExternalStore(subscribe, sideBySide, () => false);
  function pickStation(stationId: string) {
    const station = state.stations.find((s) => s.id === stationId),
      day =
        station && station.id === state.stations[0]?.id
          ? days[0]
          : station && isHome(state, station)
            ? days[days.length - 1]
            : rows.find(
                (r) => r.night?.id === stationId || r.arrivals.some((s) => s.id === stationId)
              )?.day;
    if (!day) return;
    setSelected({ day, stationId });
    document.getElementById("day-" + day)?.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  return (
    <div className="grid grid-cols-1 lg:grid-cols-[11fr_9fr]" style={{ gap: "var(--ts-space-lg)" }}>
      <div className="lg:order-2 lg:sticky lg:top-20 lg:self-start">
        {days.length > 0 &&
          (probeWebGL2() ? (
            <Suspense fallback={<EmptyState kind="pending" title={t("loading")} />}>
              <RouteMap
                stations={state.stations}
                handedOver={handed}
                selectedId={selectedId}
                onSelect={pickStation}
                height={beside ? "calc(100vh - 7rem)" : "38vh"}
              />
            </Suspense>
          ) : (
            <p className="t-caption">{t("route.map.unavailable")}</p>
          ))}
      </div>
      <div className="lg:order-1 min-w-0">
        <DayPlanSection
          ctx={ctx}
          selectedDay={selectedDay}
          onSelect={(day) => setSelected({ day, stationId: null })}
        />
      </div>
    </div>
  );
}
