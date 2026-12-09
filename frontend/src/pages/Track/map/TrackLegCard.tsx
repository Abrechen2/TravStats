import TrackLegTools from "../cleanup/TrackLegTools";
import { useState } from "react";
import type { JSX } from "react";
import { Link } from "react-router-dom";
import { token } from "../../../components/ui/tokens";
import { useCoarsePointer } from "../../../hooks/useCoarsePointer";
import { useTranslation } from "../../../hooks/useTranslation";
import { useEscapeClose } from "../../../hooks/useEscapeClose";
import { apiErrorMachineCode } from "../../../lib/apiError";
import { trackErrorKey, travTrackApi } from "../../../lib/api/travtrack";
import {
  PICKABLE_MODES,
  travTrackLegsApi,
  type PickableMode,
  type TravTrackLeg,
} from "../../../lib/api/travtrackLegs";
import { logger } from "../../../lib/logger";
import { legFigures, legModeLabel, makeNumber, spanText } from "./trackLegFormat";
import { pillStyle } from "./trackMapStyle";
import { reportPageError } from "../../../store/pageErrorStore";

/**
 * One leg in numbers (spec 2026-11-03-travtrack-legs, W1/W2): its mode and
 * where that mode came from, the figures (a dash where the server could not
 * derive one), the logbook entry behind it, and the mode chips. A chip writes
 * the correction to the server and only then does the leg change — a failed
 * save toasts that it was not saved and the card keeps the server's mode.
 */
export default function TrackLegCard({
  leg,
  zone,
  entryHref,
  onClose,
  onChanged,
  onReplay,
  pointsShown,
  onTogglePoints,
  onOpenDay = null,
  onDeleted = null,
  modeColor = null,
}: {
  leg: TravTrackLeg;
  zone: string;
  /** The logbook page of `leg.entryRef`, when the day's timeline names it. */
  entryHref: string | null;
  onClose: () => void;
  /** Reads the day again after a saved correction. */
  onChanged: () => Promise<void>;
  /** Starts the replay limited to this leg; null where there is nothing to replay (or no replay at this span). */
  onReplay: (() => void) | null;
  /** Whether the leg's vertices are drawn as markers. */
  pointsShown: boolean;
  onTogglePoints: () => void;
  /** The range view's „Tag öffnen"; null on a day, where the day is already open. */
  onOpenDay?: (() => void) | null;
  /** After the leg's points are deleted; null hides the delete action. */
  onDeleted?: (() => void) | null;
  /** The mode's colour on the map (colour by transport mode); null draws no swatch. */
  modeColor?: string | null;
}): JSX.Element {
  useEscapeClose(true, onClose);
  const { t, i18n } = useTranslation(["track"]);
  const coarse = useCoarsePointer();
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const number = makeNumber(i18n.language);

  const choose = async (mode: PickableMode | null) => {
    setBusy(true);
    try {
      await travTrackLegsApi.setMode({ fromMs: leg.fromMs, untilMs: leg.untilMs }, mode);
    } catch (err: unknown) {
      logger.warn("TravTrack leg mode could not be saved", err);
      reportPageError(t("track:legs.modeFailed", { reason: t(trackErrorKey(err)) }));
      // The leg is gone (re-derived after late points): read the day so the stale one goes.
      if (apiErrorMachineCode(err) === "TRAVTRACK_LEG_NOT_FOUND") {
        try {
          await onChanged();
        } catch (refreshError) {
          logger.warn("Failed to re-read the day after a vanished TravTrack leg", refreshError);
        }
      }
      setBusy(false);
      return;
    }
    try {
      await onChanged();
    } catch (err: unknown) {
      logger.warn("TravTrack day could not be read after a leg correction", err);
      reportPageError(t("track:legs.reloadFailed"), "warning");
    } finally {
      setBusy(false);
    }
  };

  const removePoints = async () => {
    setBusy(true);
    try {
      await travTrackApi.deleteSpan({ fromMs: leg.fromMs, untilMs: leg.untilMs });
    } catch (err: unknown) {
      logger.warn("TravTrack leg points could not be deleted", err);
      reportPageError(t("track:legs.deleteFailed", { reason: t(trackErrorKey(err)) }));
      setBusy(false);
      setConfirmDelete(false);
      return;
    }
    setBusy(false);
    onDeleted?.();
  };

  const vertices = leg.ranges.reduce((n, r) => n + (r.to - r.from + 1), 0);
  const manual = leg.modeSource === "manual";
  return (
    <div
      role="dialog"
      aria-label={t("track:legs.cardTitle")}
      data-testid="track-leg-card"
      className="flex flex-col gap-2"
      style={{ width: "100%" }}
    >
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="t-card-title" data-testid="track-leg-mode">
          {modeColor && (
            <span
              aria-hidden
              data-testid="track-leg-swatch"
              style={{
                display: "inline-block",
                width: 10,
                height: 10,
                borderRadius: 999,
                marginRight: 6,
                background: modeColor,
              }}
            />
          )}
          {legModeLabel(leg, t)}
        </h3>
        <span className="t-caption tabular-nums">{spanText(leg.fromMs, leg.untilMs, zone, t)}</span>
      </div>
      <p className="t-caption" data-testid="track-leg-source" hidden={leg.possible === true}>
        {t(`track:legs.source.${leg.modeSource}`)}
        {entryHref && (
          <>
            {" · "}
            <Link to={entryHref}>{t("track:legs.openEntry")}</Link>
          </>
        )}
      </p>
      <dl className="grid grid-cols-2 gap-2" data-testid="track-leg-figures">
        {legFigures(leg, t, number).map(({ key, value }) => (
          <div
            key={key}
            data-figure={key}
            style={{ background: token("surface2"), borderRadius: 10, padding: 8 }}
          >
            <dt className="t-caption">{t(`track:legs.figure.${key}`)}</dt>
            <dd className="tabular-nums" style={{ fontWeight: 700 }}>
              {value}
            </dd>
          </div>
        ))}
        <div
          data-figure="points"
          style={{ background: token("surface2"), borderRadius: 10, padding: 8 }}
        >
          <dt className="t-caption">{t("track:legs.figure.points")}</dt>
          <dd className="tabular-nums" style={{ fontWeight: 700 }}>
            {number(vertices, 0)}
          </dd>
        </div>
      </dl>
      {leg.possible && (
        <p className="t-caption" data-testid="track-leg-possible-note">
          {t("track:legs.possibleNote")}
        </p>
      )}
      {!leg.possible && (
        <div role="group" aria-label={t("track:legs.modeGroup")} className="flex flex-wrap gap-2">
          {PICKABLE_MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              disabled={busy}
              aria-pressed={manual && leg.mode === mode}
              data-mode={mode}
              onClick={() => void choose(mode)}
              style={pillStyle(manual && leg.mode === mode, coarse ? 44 : 36)}
            >
              {t(`track:legs.mode.${mode}`)}
            </button>
          ))}
          <button
            type="button"
            disabled={busy}
            aria-pressed={!manual}
            data-mode="auto"
            onClick={() => void choose(null)}
            style={pillStyle(!manual, coarse ? 44 : 36)}
          >
            {t("track:legs.mode.auto")}
          </button>
        </div>
      )}
      {!leg.possible && (
        <div className="flex flex-wrap gap-2">
          {onReplay && (
            <button
              type="button"
              data-testid="track-leg-replay"
              onClick={onReplay}
              style={pillStyle(false, coarse ? 44 : 36)}
            >
              {t("track:legs.replay")}
            </button>
          )}
          <button
            type="button"
            data-testid="track-leg-points"
            aria-pressed={pointsShown}
            onClick={onTogglePoints}
            style={pillStyle(pointsShown, coarse ? 44 : 36)}
          >
            {t(pointsShown ? "track:legs.hidePoints" : "track:legs.showPoints")}
          </button>
          {onOpenDay && (
            <button
              type="button"
              data-testid="track-leg-open-day"
              onClick={onOpenDay}
              style={pillStyle(false, coarse ? 44 : 36)}
            >
              {t("track:legs.openDay")}
            </button>
          )}
          {onDeleted && !confirmDelete && (
            <button
              type="button"
              data-testid="track-leg-delete"
              disabled={busy}
              onClick={() => setConfirmDelete(true)}
              style={pillStyle(false, coarse ? 44 : 36)}
            >
              {t("track:legs.delete")}
            </button>
          )}
        </div>
      )}
      {confirmDelete && (
        <div role="alertdialog" aria-label={t("track:legs.delete")} data-testid="track-leg-confirm">
          <p className="t-body">{t("track:legs.deleteConfirm", { n: number(vertices, 0) })}</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              data-testid="track-leg-delete-yes"
              disabled={busy}
              onClick={() => void removePoints()}
              style={pillStyle(true, coarse ? 44 : 36)}
            >
              {t("track:legs.deleteYes")}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setConfirmDelete(false)}
              style={pillStyle(false, coarse ? 44 : 36)}
            >
              {t("track:legs.deleteNo")}
            </button>
          </div>
        </div>
      )}
      {!leg.possible && <TrackLegTools leg={leg} zone={zone} onChanged={onChanged} />}
      <button
        type="button"
        className="underline"
        onClick={onClose}
        style={{ alignSelf: "flex-start", minHeight: coarse ? 44 : 32 }}
      >
        {t("track:legs.wholeDay")}
      </button>
    </div>
  );
}
