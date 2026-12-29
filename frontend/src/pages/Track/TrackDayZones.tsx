import type { JSX } from "react";
import Pill from "../../components/ui/Pill";
import Toggletip from "../../components/ui/Toggletip";
import { token } from "../../components/ui/tokens";
import { useTranslation } from "../../hooks/useTranslation";
import type { TravTrackDay } from "../../lib/api/travtrack";
import { formatTime } from "../../lib/format";
import { isSkippedDay } from "../../lib/travelDayZones";
import { visibleZoneChanges } from "../../shared/time";
import { spanText } from "./map/trackLegFormat";

/**
 * What the travel-local day (ADR 0004) adds to the day view: the zone the day is
 * read on and why (a chip with its source), every window of the date when the clock
 * made more than one, one note per zone change worded on BOTH clocks, and the
 * skipped date. Nothing renders for an older server, which sends none of the fields.
 */
export default function TrackDayZones({ day }: { day: TravTrackDay }): JSX.Element | null {
  const { t } = useTranslation(["track"]);
  const windows = day.windows ?? [];
  // Only changes where the clock really moves: a notice for Berlin -> Vienna says nothing (forgejo#468).
  const changes = visibleZoneChanges(day.zoneChanges ?? []);
  if (!day.zoneSource && day.windows === undefined) return null;

  if (isSkippedDay(day)) {
    return (
      <p className="t-caption flex items-center gap-2" data-testid="track-day-skipped" role="note">
        <Pill color={token("warn")}>{t("track:travelDay.skipped")}</Pill>
        <span>{t("track:travelDay.skippedNote")}</span>
        <Toggletip
          content={t("track:travelDay.skippedHelp")}
          subject={t("track:travelDay.skipped")}
        />
      </p>
    );
  }

  const showWindows = windows.length > 1;
  return (
    <section
      className="flex flex-col gap-1"
      aria-label={t("track:travelDay.title")}
      data-testid="track-day-zones"
    >
      <p className="t-caption flex flex-wrap items-center gap-2">
        {day.zoneSource && (
          <>
            <Pill color={token("muted")}>{day.zone}</Pill>
            <span data-testid="track-day-zone-source">
              {t(`track:travelDay.source.${day.zoneSource}`)}
            </span>
            <Toggletip
              content={t("track:travelDay.chipHelp")}
              subject={t("track:travelDay.chipSubject")}
            />
          </>
        )}
        {day.dayRule && day.dayRule !== "local" && (
          <span data-testid="track-day-rule">{t(`track:travelDay.rule.${day.dayRule}`)}</span>
        )}
      </p>
      {showWindows && (
        <p className="t-caption" data-testid="track-day-windows">
          {t("track:travelDay.windows", {
            windows: windows
              .map((w) => spanText(Date.parse(w.fromAt), Date.parse(w.untilAt), w.zone, t))
              .join(" · "),
          })}
        </p>
      )}
      {changes.map((c) => {
        const at = Date.parse(c.at);
        return (
          <p key={c.at} className="t-caption" role="note" data-testid="track-zone-change">
            {t("track:travelDay.change", {
              fromClock: formatTime(at, { timeZone: c.from }),
              fromZone: c.from,
              toClock: formatTime(at, { timeZone: c.to }),
              toZone: c.to,
            })}
          </p>
        );
      })}
    </section>
  );
}
