import type { ZoneOrAt } from "../../lib/travelDayZones";
import type { JSX } from "react";
import { alpha, token } from "../../components/ui/tokens";
import { useCoarsePointer } from "../../hooks/useCoarsePointer";
import { useTranslation } from "../../hooks/useTranslation";
import { useState } from "react";
import { trackErrorKey } from "../../lib/api/travtrack";
import {
  travTrackLegsApi,
  type TravTrackLeg,
  type TravTrackStop,
} from "../../lib/api/travtrackLegs";
import { logger } from "../../lib/logger";
import TrackStopCoverage from "./map/TrackStopCoverage";
import StopEvidenceBadge from "../../components/dawarich/StopEvidenceBadge";
import TrackStopPlace from "./map/TrackStopPlace";
import { durationText, isHomeStop, legModeLabel, makeNumber, spanText } from "./map/trackLegFormat";
import { Icon } from "../../components/ui/Icon";
import type { TrackSelection } from "./map/trackLegs";
import { TRACK_COLOR } from "./map/trackMapLayers";
import InlineError from "../../components/ui/InlineError";

/**
 * The day's journeys between its dwells (spec 2026-11-03-travtrack-legs, W1):
 * a leg row says mode, distance, length and time, a stop row its span. A row
 * selects its leg or stop on the map; the pressed row is the selected one.
 */
export default function TrackLegList({
  date,
  zone,
  legs,
  stops,
  selection,
  onSelect,
  onStopPlaceChanged,
}: {
  date: string;
  zone: ZoneOrAt;
  legs: readonly TravTrackLeg[];
  stops: readonly TravTrackStop[];
  selection: TrackSelection | null;
  onSelect: (selection: TrackSelection | null) => void;
  /** A stop was named or un-named: read the day again. */
  onStopPlaceChanged?: () => void;
}): JSX.Element {
  const { t, i18n } = useTranslation(["track"]);
  const coarse = useCoarsePointer();
  const number = makeNumber(i18n.language);
  const [restoreFailure, setRestoreFailure] = useState<string | null>(null);
  const restore = async (stop: TravTrackStop) => {
    setRestoreFailure(null);
    try {
      await travTrackLegsApi.setStopDismissed(
        { fromMs: stop.fromMs, untilMs: stop.untilMs },
        false
      );
      onStopPlaceChanged?.();
    } catch (err: unknown) {
      logger.warn("TravTrack stop could not be restored", err);
      setRestoreFailure(trackErrorKey(err));
    }
  };
  const rows = [
    ...legs.map((leg) => ({ kind: "leg" as const, at: leg.fromMs, leg })),
    ...stops.map((stop) => ({ kind: "stop" as const, at: stop.fromMs, stop })),
  ].sort((a, b) => a.at - b.at);
  const here = selection?.date === date;
  const rowStyle = (on: boolean) => ({
    minHeight: coarse ? 44 : 36,
    textAlign: "left" as const,
    border: `1px solid ${on ? TRACK_COLOR : "transparent"}`,
    borderRadius: 8,
    padding: "4px 8px",
    background: on ? alpha(TRACK_COLOR, 14) : "transparent",
    color: token("text"),
    cursor: "pointer",
    opacity: here && !on ? 0.6 : 1,
  });
  return (
    <section className="flex flex-col gap-1" aria-label={t("track:legs.title")}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="t-card-title">{t("track:legs.title")}</h2>
        {here && (
          <button
            type="button"
            className="underline"
            onClick={() => onSelect(null)}
            style={{ minHeight: coarse ? 44 : 32 }}
          >
            {t("track:legs.wholeDay")}
          </button>
        )}
      </div>
      <ol className="flex flex-col gap-1" data-testid="track-legs">
        {rows.map((row) => {
          if (row.kind === "stop" && row.stop.dismissed) {
            // A wait the owner dismissed: not a stop any more, but one tap brings it back.
            return (
              <li key={`stop-${row.stop.fromMs}`} className="flex flex-wrap items-center gap-2">
                <span className="t-caption tabular-nums">
                  {spanText(row.stop.fromMs, row.stop.untilMs, zone, t)}
                </span>
                <span className="t-caption" data-testid="track-stop-dismissed">
                  {t("track:stop.dismissed")}
                </span>
                <button
                  type="button"
                  className="underline t-caption"
                  onClick={() => void restore(row.stop)}
                  data-testid="track-stop-restore"
                  style={{ minHeight: coarse ? 44 : 32 }}
                >
                  {t("track:stop.restore")}
                </button>
              </li>
            );
          }
          if (row.kind === "stop") {
            const on = selection?.kind === "stop" && here && selection.fromMs === row.stop.fromMs;
            if (isHomeStop(row.stop) && !on) {
              // Home is the quiet part of a day: one grey line, no coverage bar, no lookup. A tap opens it.
              return (
                <li key={`stop-${row.stop.fromMs}`}>
                  <button
                    type="button"
                    aria-pressed={false}
                    data-testid="track-stop-row"
                    data-home="true"
                    onClick={() => onSelect({ kind: "stop", date, fromMs: row.stop.fromMs })}
                    className="flex w-full flex-wrap items-center gap-3 t-body"
                    style={{ ...rowStyle(false), color: token("muted") }}
                  >
                    <span className="t-caption tabular-nums">
                      {spanText(row.stop.fromMs, row.stop.untilMs, zone, t)}
                    </span>
                    <span className="flex items-center gap-1" data-testid="track-stop-home">
                      <Icon name="house" size={16} />
                      {t("track:stop.place.home")}
                    </span>
                    <span className="t-caption">
                      {durationText(row.stop.untilMs - row.stop.fromMs, t)}
                    </span>
                  </button>
                </li>
              );
            }
            return (
              <li key={`stop-${row.stop.fromMs}`}>
                <button
                  type="button"
                  aria-pressed={on}
                  data-testid="track-stop-row"
                  onClick={() => onSelect({ kind: "stop", date, fromMs: row.stop.fromMs })}
                  className="flex w-full flex-wrap items-center gap-3 t-body"
                  style={rowStyle(on)}
                >
                  <span className="t-caption tabular-nums">
                    {spanText(row.stop.fromMs, row.stop.untilMs, zone, t)}
                  </span>
                  <span>{t(row.stop.stayRef ? "track:stop.rowStay" : "track:stop.row")}</span>
                  <span className="t-caption">
                    {durationText(row.stop.untilMs - row.stop.fromMs, t)}
                  </span>
                </button>
                <div style={{ padding: "0 8px 4px" }}>
                  <TrackStopCoverage stop={row.stop} zone={zone} />
                  <TrackStopPlace stop={row.stop} onChanged={onStopPlaceChanged} />
                  <StopEvidenceBadge view={row.stop.evidence ?? null} />
                </div>
              </li>
            );
          }
          const { leg } = row;
          const on = selection?.kind === "leg" && here && selection.id === leg.id;
          return (
            <li key={leg.id}>
              <button
                type="button"
                aria-pressed={on}
                data-testid="track-leg-row"
                onClick={() => onSelect({ kind: "leg", date, id: leg.id })}
                className="flex w-full flex-wrap items-center gap-3 t-body"
                style={rowStyle(on)}
              >
                <span className="t-caption tabular-nums">
                  {spanText(leg.fromMs, leg.untilMs, zone, t)}
                </span>
                <span style={{ fontWeight: 600 }}>{legModeLabel(leg, t)}</span>
                <span className="tabular-nums">
                  {leg.possible ? "≈ " : ""}
                  {t("track:map.totals.km", { km: number(leg.distanceM / 1000, 1) })}
                </span>
                <span className="t-caption">{durationText(leg.durationMs, t)}</span>
              </button>
              {leg.possible && (
                <p
                  className="t-caption"
                  style={{ padding: "0 8px 4px" }}
                  data-testid="track-leg-possible-note"
                >
                  {t("track:legs.possibleNote")}
                </p>
              )}
            </li>
          );
        })}
      </ol>
      {restoreFailure && <InlineError>{t(restoreFailure)}</InlineError>}
    </section>
  );
}
