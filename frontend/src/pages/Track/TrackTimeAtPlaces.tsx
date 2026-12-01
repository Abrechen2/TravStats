import { useCallback, useEffect, useState, type JSX } from "react";
import { Link } from "react-router-dom";
import InlineError from "../../components/ui/InlineError";
import YearPicker, { type YearValue } from "../../components/ui/YearPicker";
import { useTodayZone } from "../../hooks/useTodayZone";
import { useTranslation } from "../../hooks/useTranslation";
import { trackErrorKey } from "../../lib/api/travtrack";
import { timeAtPlacesApi, type TimeAtPlacesStats } from "../../lib/api/timeAtPlaces";
import { logger } from "../../lib/logger";
import { todayIn } from "../../shared/time/clock";
import { CoverageLine } from "./timeAtPlaces/FigureCard";
import {
  BudgetCard,
  CommuteCard,
  CustomersCard,
  HabitsCard,
  HeatCard,
  HotelsCard,
  OfficeHomeCard,
  RecoveryCard,
  TripPrivateCard,
} from "./timeAtPlaces/Figures";
import Kpis from "./timeAtPlaces/Kpis";

const NS = "track:timeAtPlaces";

type State =
  | { kind: "loading" }
  | { kind: "failed"; key: string }
  | { kind: "loaded"; data: TimeAtPlacesStats };

/**
 * „Zeit an Orten" (spec 2026-11-29-time-at-places), a tab on `/track`: how much
 * measured time went to the office, home, hotels, customers and habits. Every
 * card shows on how many days it was measured and links them; a figure the days
 * cannot carry says why instead of showing 0. Laid out for the iPad first.
 */
/** How often a page that shows a running build asks again. */
const POLL_MS = 30_000;

/** Share of the account's days already built, 0–99 while anything is owed. */
export function builtPercent(f: { pendingDays: number; totalDays: number }): number {
  if (f.totalDays <= 0) return 0;
  return Math.min(99, Math.floor(((f.totalDays - f.pendingDays) / f.totalDays) * 100));
}

export default function TrackTimeAtPlaces(): JSX.Element {
  const { t } = useTranslation(["track"]);
  const thisYear = Number(todayIn(useTodayZone()).slice(0, 4));
  const [year, setYear] = useState<YearValue>(thisYear);
  const [years, setYears] = useState<number[]>([]);
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    let live = true;
    timeAtPlacesApi
      .years()
      .then((ys) => live && setYears(ys.map((y) => y.year)))
      .catch((err: unknown) => logger.warn("Time at places: years could not be loaded", err));
    return () => {
      live = false;
    };
  }, []);

  const load = useCallback(async (y: YearValue, live: () => boolean) => {
    setState({ kind: "loading" });
    try {
      const data = await timeAtPlacesApi.stats(y);
      if (live()) setState({ kind: "loaded", data });
    } catch (err: unknown) {
      logger.warn("Time at places could not be loaded", err);
      if (live()) setState({ kind: "failed", key: trackErrorKey(err) });
    }
  }, []);

  useEffect(() => {
    let live = true;
    void load(year, () => live);
    return () => {
      live = false;
    };
  }, [year, load]);

  // While the first build is still running the page follows it, quietly, until it is done.
  const owed = state.kind === "loaded" && state.data.freshness.pendingDays > 0;
  useEffect(() => {
    if (!owed) return;
    const timer = window.setInterval(() => {
      timeAtPlacesApi
        .stats(year)
        .then((data) => setState({ kind: "loaded", data }))
        .catch((err: unknown) => logger.warn("Time at places: refresh failed", err));
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [owed, year]);

  const yearList = [...new Set([...years, thisYear])].sort((a, b) => a - b);
  return (
    <section className="flex flex-col gap-3" data-testid="time-at-places">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="t-card-title" style={{ margin: 0 }}>
          {t(`${NS}.pageTitle`)}
        </h1>
        <YearPicker
          years={yearList.map((y) => ({ year: y }))}
          value={year}
          onChange={setYear}
          label={t(`${NS}.year`)}
        />
        <Link className="t-caption" to="/settings/tt-aufz#ttPlaces">
          {t(`${NS}.placesLink`)}
        </Link>
      </div>
      {state.kind === "loading" ? <p className="t-caption">{t(`${NS}.loading`)}</p> : null}
      {state.kind === "failed" ? <InlineError>{t(state.key)}</InlineError> : null}
      {state.kind === "loaded" ? (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <CoverageLine coverage={state.data.coverage} />
            {state.data.freshness.pendingDays > 0 || state.data.freshness.ruleVersion === null ? (
              <span className="t-caption" role="status">
                {t(`${NS}.building`, { percent: builtPercent(state.data.freshness) })}
              </span>
            ) : null}
            {state.data.freshness.truncated ? (
              <span className="t-caption" role="alert">
                {t(`${NS}.truncated`)}
              </span>
            ) : null}
          </div>
          <Kpis s={state.data} />
          <div className="grid gap-3 grid-cols-1 min-[1000px]:grid-cols-[2fr_1fr]">
            <OfficeHomeCard s={state.data} />
            <BudgetCard s={state.data} />
          </div>
          <div className="grid gap-3 grid-cols-1 min-[1000px]:grid-cols-2">
            <HeatCard s={state.data} />
            <CommuteCard s={state.data} />
            <CustomersCard s={state.data} />
            <HotelsCard s={state.data} />
            <TripPrivateCard s={state.data} />
            <HabitsCard s={state.data} />
            <RecoveryCard s={state.data} />
          </div>
        </>
      ) : null}
    </section>
  );
}
