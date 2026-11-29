import { useEffect, useState, type JSX } from "react";
import { Link } from "react-router-dom";
import { useTodayZone } from "../../hooks/useTodayZone";
import { useTranslation } from "../../hooks/useTranslation";
import { useTravTrackVisible } from "../../hooks/useTravTrackVisible";
import { hoursText, timeAtPlacesApi, type TimeAtPlacesStats } from "../../lib/api/timeAtPlaces";
import { logger } from "../../lib/logger";
import { appLocale } from "../../lib/units";
import { todayIn } from "../../shared/time/clock";
import InlineError from "../ui/InlineError";

const NS = "track:timeAtPlaces";

/**
 * „Zeit an Orten" on the dashboard (spec 2026-11-29): this year's office days
 * and time at home as two small tiles under „Zuletzt gesehen", linking to the
 * full page. Drawn only when a figure has a measured value; an abstaining
 * figure stays off the dashboard (its reason lives on the page), a failed load
 * says so.
 */
export function TimeAtPlacesCard(): JSX.Element | null {
  const visible = useTravTrackVisible();
  const { t, i18n } = useTranslation(["track"]);
  const year = Number(todayIn(useTodayZone()).slice(0, 4));
  const [data, setData] = useState<TimeAtPlacesStats | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!visible) return;
    let live = true;
    timeAtPlacesApi
      .stats(year)
      .then((d) => live && setData(d))
      .catch((err: unknown) => {
        logger.warn("Dashboard: time at places could not be loaded", err);
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [visible, year]);

  if (!visible) return null;
  if (failed) return <InlineError>{t(`${NS}.dashboardFailed`)}</InlineError>;
  const office = data?.office.value ?? null;
  const home = data?.home.value ?? null;
  if (!data || (!office && !home)) return null;
  const h = (ms: number) => t(`${NS}.hours`, { value: hoursText(ms, appLocale(i18n.language)) });
  return (
    <Link
      to="/track/time"
      data-testid="time-at-places-card"
      style={{
        width: 240,
        background: "var(--ts-surface)",
        border: "1px solid var(--ts-border)",
        borderRadius: "var(--ts-radius-card)",
        padding: "8px 14px",
        display: "flex",
        flexDirection: "column",
        gap: 4,
        pointerEvents: "auto",
        textDecoration: "none",
        color: "inherit",
      }}
    >
      <span className="t-label-mono" style={{ color: "var(--ts-muted)" }}>
        {t(`${NS}.dashboardLabel`, { year })}
      </span>
      {office ? (
        <span className="t-body">
          {t(`${NS}.dashboardOffice`, { count: office.days, hours: h(office.totalMs) })}
        </span>
      ) : null}
      {home && home.perMeasuredDayMs !== null ? (
        <span className="t-body">
          {t(`${NS}.dashboardHome`, { hours: h(home.perMeasuredDayMs) })}
        </span>
      ) : null}
      <span className="t-caption">
        {t(`${NS}.coverage`, {
          measured: data.coverage.measuredDays,
          total: data.coverage.totalDays,
        })}
      </span>
    </Link>
  );
}
