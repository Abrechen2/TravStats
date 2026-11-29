import { useCallback, useEffect, useState, type JSX } from "react";
import { Link } from "react-router-dom";
import Button from "../../components/ui/Button";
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
  HomeCard,
  HotelsCard,
  OfficeCard,
  RecoveryCard,
  TripPrivateCard,
} from "./timeAtPlaces/Figures";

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
export default function TrackTimeAtPlaces(): JSX.Element {
  const { t } = useTranslation(["track"]);
  const thisYear = Number(todayIn(useTodayZone()).slice(0, 4));
  const [year, setYear] = useState<YearValue>(thisYear);
  const [years, setYears] = useState<number[]>([]);
  const [state, setState] = useState<State>({ kind: "loading" });
  const [rebuild, setRebuild] = useState<"idle" | "busy" | "queued" | "failed">("idle");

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

  const startRebuild = async (): Promise<void> => {
    setRebuild("busy");
    try {
      await timeAtPlacesApi.rebuild();
      setRebuild("queued");
    } catch (err: unknown) {
      logger.warn("Time at places: rebuild failed", err);
      setRebuild("failed");
    }
  };

  const yearList = [...new Set([...years, thisYear])].sort((a, b) => a - b);
  return (
    <section className="flex flex-col gap-3" data-testid="time-at-places">
      <div className="flex flex-wrap items-center gap-3">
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
                {t(`${NS}.pending`, { count: state.data.freshness.pendingDays })}
              </span>
            ) : null}
            {state.data.freshness.truncated ? (
              <span className="t-caption" role="alert">
                {t(`${NS}.truncated`)}
              </span>
            ) : null}
            <Button disabled={rebuild === "busy"} onClick={() => void startRebuild()}>
              {t(`${NS}.rebuild`)}
            </Button>
            {rebuild === "queued" ? (
              <span className="t-caption" role="status">
                {t(`${NS}.rebuildQueued`)}
              </span>
            ) : null}
            {rebuild === "failed" ? <InlineError>{t(`${NS}.rebuildFailed`)}</InlineError> : null}
          </div>
          <div
            className="grid gap-3"
            style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 380px), 1fr))" }}
          >
            <OfficeCard s={state.data} />
            <HomeCard s={state.data} />
            <CommuteCard s={state.data} />
            <BudgetCard s={state.data} />
            <HotelsCard s={state.data} />
            <CustomersCard s={state.data} />
            <TripPrivateCard s={state.data} />
            <HabitsCard s={state.data} />
            <RecoveryCard s={state.data} />
          </div>
        </>
      ) : null}
    </section>
  );
}
