import { useState } from "react";
import type { JSX } from "react";
import { Link } from "react-router-dom";
import { useCoarsePointer } from "../../../hooks/useCoarsePointer";
import { useTranslation } from "../../../hooks/useTranslation";
import { useEscapeClose } from "../../../hooks/useEscapeClose";
import { trackErrorKey } from "../../../lib/api/travtrack";
import { dawarichStaysApi } from "../../../lib/api/dawarichStays";
import { travTrackLegsApi, type TravTrackStop } from "../../../lib/api/travtrackLegs";
import { logger } from "../../../lib/logger";
import { stayInboxHref, stayStatusColor } from "../TrackStays";
import StopEvidenceBadge from "../../../components/dawarich/StopEvidenceBadge";
import TrackStopCoverage from "./TrackStopCoverage";
import TrackStopPlace from "./TrackStopPlace";
import { durationText, spanText } from "./trackLegFormat";
import { pillStyle } from "./trackMapStyle";
import InlineError from "../../../components/ui/InlineError";
import TourPickActions from "../tour/TourPickActions";

/**
 * One stop (a dwell between legs) opened from its marker: its time span and
 * length, and — where the server tied it to a stay — that stay's status with
 * the actions the stays page has: an open one is reviewed (accepted) in its
 * inbox card, which asks for the name and place, or declined right here; a
 * failed decline says why and keeps the stay open.
 */
export default function TrackStopCard({
  stop,
  zone,
  onClose,
  onChanged,
}: {
  stop: TravTrackStop;
  zone: string;
  onClose: () => void;
  /** Reads the day again after the stay was declined. */
  onChanged: () => Promise<void>;
}): JSX.Element {
  useEscapeClose(true, onClose);
  const { t } = useTranslation(["track"]);
  const coarse = useCoarsePointer();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const stay = stop.stayRef;

  const decline = async () => {
    if (!stay) return;
    setBusy(true);
    setFailure(null);
    try {
      await dawarichStaysApi.reject(stay.id);
    } catch (err: unknown) {
      logger.warn("TravTrack stay could not be declined", err);
      setFailure(trackErrorKey(err));
      setBusy(false);
      return;
    }
    try {
      await onChanged();
    } catch (err: unknown) {
      logger.warn("TravTrack day could not be read after declining a stay", err);
      setFailure("track:legs.reloadFailed");
    } finally {
      setBusy(false);
    }
  };

  const dismiss = async () => {
    setBusy(true);
    setFailure(null);
    try {
      await travTrackLegsApi.setStopDismissed({ fromMs: stop.fromMs, untilMs: stop.untilMs }, true);
    } catch (err: unknown) {
      logger.warn("TravTrack stop could not be dismissed", err);
      setFailure(trackErrorKey(err));
      setBusy(false);
      return;
    }
    try {
      await onChanged();
      onClose();
    } catch (err: unknown) {
      logger.warn("TravTrack day could not be read after dismissing a stop", err);
      setFailure("track:legs.reloadFailed");
    } finally {
      setBusy(false);
    }
  };

  const status = stay?.status;
  const title = t(stay ? "track:stop.titleStay" : "track:stop.title");
  return (
    <div
      role="dialog"
      aria-label={title}
      data-testid="track-stop-card"
      className="flex flex-col gap-2"
      style={{ width: "100%" }}
    >
      <h3 className="t-card-title">{title}</h3>
      <p className="t-body tabular-nums" data-testid="track-stop-span">
        {spanText(stop.fromMs, stop.untilMs, zone, t)}
        {" · "}
        {durationText(stop.untilMs - stop.fromMs, t)}
      </p>
      <TrackStopCoverage stop={stop} zone={zone} />
      <TrackStopPlace stop={stop} zone={zone} onChanged={() => void onChanged()} />
      <StopEvidenceBadge view={stop.evidence ?? null} />
      {stay ? (
        <p
          className="t-caption"
          data-testid="track-stop-status"
          style={{ fontWeight: 600, color: stayStatusColor(status) }}
        >
          {t(`track:stays.state.${status}`, { defaultValue: t("track:stop.stateOther") })}
        </p>
      ) : (
        <p className="t-caption" data-testid="track-stop-nostay">
          {t("track:stop.noStay")}
        </p>
      )}
      {failure && <InlineError>{t(failure)}</InlineError>}
      {/* A stop starts a tour where it is left and ends one where it is reached. */}
      <TourPickActions startMs={stop.untilMs} endMs={stop.fromMs} zone={zone} />
      <div className="flex flex-wrap items-center gap-2">
        {stay && status === "pending" && (
          <>
            <Link
              to={stayInboxHref(stay.id)}
              data-testid="track-stop-review"
              style={{
                ...pillStyle(true, coarse ? 44 : 36),
                display: "inline-flex",
                alignItems: "center",
              }}
            >
              {t("track:stays.review")}
            </Link>
            <button
              type="button"
              disabled={busy}
              onClick={() => void decline()}
              data-testid="track-stop-reject"
              style={pillStyle(false, coarse ? 44 : 36)}
            >
              {t(busy ? "track:stop.rejecting" : "track:stop.reject")}
            </button>
          </>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => void dismiss()}
          data-testid="track-stop-dismiss"
          style={pillStyle(false, coarse ? 44 : 36)}
        >
          {t("track:stop.dismiss")}
        </button>
        <button
          type="button"
          className="underline"
          onClick={onClose}
          style={{ minHeight: coarse ? 44 : 32 }}
        >
          {t("track:legs.wholeDay")}
        </button>
      </div>
    </div>
  );
}
