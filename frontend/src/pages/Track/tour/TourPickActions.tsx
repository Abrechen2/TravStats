import { useState, type JSX } from "react";
import { useTranslation } from "../../../hooks/useTranslation";
import { localDay } from "../../../shared/time/zone";
import TourFromTrackDialog, { type TourDialogRequest } from "./TourFromTrackDialog";
import { localClockOf } from "./tourSpanClock";
import { useTourPickStore } from "./tourPickStore";

/**
 * "Tour von hier" on a stop or a leg (spec 2026-12-03-tour-from-track, entry
 * B): the first tap sets the start, the second the end — or "bis nach Hause"
 * reads the end as the return home. Either opens the "Tour aus Track" dialog,
 * which still lets both be moved. "Tour aus Track" opens it for the day.
 *
 * A stop starts a tour where it is left (`startMs`) and ends one where it is
 * reached (`endMs`); a leg starts at its start and ends at its end.
 */
export default function TourPickActions({
  startMs,
  endMs,
  zone,
}: {
  startMs: number;
  endMs: number;
  zone: string;
}): JSX.Element {
  const { t } = useTranslation(["track"]);
  const { startMs: picked, setStart, clear } = useTourPickStore();
  const [request, setRequest] = useState<TourDialogRequest | null>(null);
  const open = (r: TourDialogRequest) => {
    clear();
    setRequest(r);
  };

  return (
    <div className="flex flex-col gap-1" data-testid="tour-pick-actions">
      {picked === null ? (
        <div className="flex flex-wrap gap-3">
          <button type="button" className="underline" onClick={() => setStart(startMs)}>
            {t("track:tourFromTrack.pick.from")}
          </button>
          <button
            type="button"
            className="underline"
            onClick={() => open({ kind: "day", day: localDay(startMs, zone), aroundMs: startMs })}
          >
            {t("track:tourFromTrack.open")}
          </button>
        </div>
      ) : (
        <>
          <p className="t-caption" role="status">
            {t("track:tourFromTrack.pick.startSet", {
              at: localClockOf(picked, zone).replace("T", " "),
            })}
          </p>
          <div className="flex flex-wrap gap-3">
            {endMs > picked && (
              <button
                type="button"
                className="underline"
                onClick={() => open({ kind: "span", span: { fromMs: picked, untilMs: endMs } })}
              >
                {t("track:tourFromTrack.pick.to")}
              </button>
            )}
            <button
              type="button"
              className="underline"
              onClick={() => open({ kind: "toHome", fromMs: picked })}
            >
              {t("track:tourFromTrack.pick.toHome")}
            </button>
            <button type="button" className="underline" onClick={clear}>
              {t("track:tourFromTrack.pick.discard")}
            </button>
          </div>
        </>
      )}
      {request && (
        <TourFromTrackDialog request={request} zone={zone} onClose={() => setRequest(null)} />
      )}
    </div>
  );
}
