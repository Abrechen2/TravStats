import { useEffect, useState, type JSX } from "react";
import { useNavigate } from "react-router-dom";
import Button from "../../../components/ui/Button";
import DateField from "../../../components/ui/DateField";
import Dialog from "../../../components/ui/Dialog";
import InlineError from "../../../components/ui/InlineError";
import { useTranslation } from "../../../hooks/useTranslation";
import { apiErrorMachineCode } from "../../../lib/apiError";
import { trackErrorKey } from "../../../lib/api/travtrack";
import {
  travTrackTourApi,
  type TourSuggestion,
  type TrackSpanMs,
} from "../../../lib/api/travtrackTour";
import { formatLocalDate } from "../../../lib/format";
import { logger } from "../../../lib/logger";
import { localDay } from "../../../shared/time/zone";
import { ROADTRIP_VEHICLES, type RoadtripVehicle } from "../../../shared/tour/roadtrip";
import { instantOfLocal, localClockOf } from "./tourSpanClock";

/** What opened the dialog: a day (entry A), two taps (entry B), or a start "bis nach Hause". */
export type TourDialogRequest =
  | { kind: "day"; day: string; aroundMs?: number }
  | { kind: "span"; span: TrackSpanMs }
  | { kind: "toHome"; fromMs: number };

const SUGGEST_REASONS = new Set(["noHome", "noReturnHome", "noPoints", "truncated"]);
const PREVIEW_REASONS = new Set(["tooLong", "noPoints", "truncated", "tooFewStations"]);
type Clock = { local: string; ms: number | null };
const EMPTY: Clock = { local: "", ms: null };
const edited = (local: string, zone: string): Clock => ({ local, ms: instantOfLocal(local, zone) });

/** A tapped span within this of the suggested ride is that ride: the hint applies. */
const SAME_RIDE_MS = 15 * 60_000;

function reasonOf(error: unknown): string | null {
  const reason = (error as { response?: { data?: { reason?: unknown } } } | null)?.response?.data
    ?.reason;
  return typeof reason === "string" ? reason : null;
}

/** The DE/EN key a failure is said with; never a server string. */
export function tourFailureKey(error: unknown): string {
  const code = apiErrorMachineCode(error);
  const reason = reasonOf(error);
  if (code === "TOUR_FROM_TRACK_OVERLAP") return "track:tourFromTrack.error.overlap";
  if (code === "TRAVTRACK_TOUR_SUGGEST_FAILED" && reason && SUGGEST_REASONS.has(reason))
    return `track:tourFromTrack.error.${reason}`;
  if (code === "TRAVTRACK_ROADTRIP_PREVIEW_FAILED" && reason && PREVIEW_REASONS.has(reason))
    return `track:roadtrip.preview.${reason}`;
  return trackErrorKey(error);
}

const sameRide = (a: TrackSpanMs, b: TrackSpanMs | null) =>
  !!b &&
  Math.abs(a.fromMs - b.fromMs) <= SAME_RIDE_MS &&
  Math.abs(a.untilMs - b.untilMs) <= SAME_RIDE_MS;

/**
 * "Tour aus Track" (spec 2026-12-03-tour-from-track): start, end and vehicle,
 * pre-filled from leaving home to coming back (or between the longest
 * standstills), every one of them movable. Saving writes one tour — one
 * across a night becomes a roadtrip — with every stop as a station; every
 * failure is said as itself.
 */
export default function TourFromTrackDialog({
  request,
  zone,
  onClose,
}: {
  request: TourDialogRequest;
  /** The profile zone the day view is drawn on. */
  zone: string;
  onClose: () => void;
}): JSX.Element {
  const { t } = useTranslation(["track", "roadtrips"]);
  const navigate = useNavigate();
  const text = (key: string, values?: Record<string, unknown>) =>
    t(`track:tourFromTrack.${key}`, values);
  const [loading, setLoading] = useState(true);
  const [hint, setHint] = useState<TourSuggestion | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // The instant is kept beside its wall clock: an untouched suggestion in a DST fold (02:30
  // twice) must save the instant it was, not the first reading of its clock.
  const [from, setFromClock] = useState<Clock>(EMPTY);
  const [until, setUntilClock] = useState<Clock>(EMPTY);
  const setFrom = (ms: number) => setFromClock({ local: localClockOf(ms, zone), ms });
  const setUntil = (ms: number) => setUntilClock({ local: localClockOf(ms, zone), ms });
  const [vehicle, setVehicle] = useState<RoadtripVehicle>("car");
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const requestKey = JSON.stringify(request);

  useEffect(() => {
    let live = true;
    const req = JSON.parse(requestKey) as TourDialogRequest;
    const given = req.kind === "span" ? req.span : null;
    const start = req.kind === "toHome" ? req.fromMs : (given?.fromMs ?? null);
    if (given) {
      setFrom(given.fromMs);
      setUntil(given.untilMs);
    } else if (start !== null) setFrom(start);
    const day =
      req.kind === "day"
        ? req.day
        : localDay(req.kind === "span" ? req.span.fromMs : req.fromMs, zone);
    setName(text("defaultName", { day: formatLocalDate(day) }));
    const read = async () => {
      try {
        const s = await travTrackTourApi.suggest(
          req.kind === "toHome"
            ? { fromMs: req.fromMs, toHome: "1" }
            : req.kind === "day"
              ? { day: req.day, ...(req.aroundMs !== undefined ? { aroundMs: req.aroundMs } : {}) }
              : { day, aroundMs: req.span.fromMs }
        );
        if (!live) return;
        setHint(s);
        if (!given && s.span) {
          setFrom(s.span.fromMs);
          setUntil(s.span.untilMs);
        }
        const ride = given ?? s.span;
        if (s.vehicleHint && ride && (!given || sameRide(given, s.span))) setVehicle(s.vehicleHint);
      } catch (error) {
        logger.warn("Tour from track: the suggestion failed", error);
        // A tapped span stands on its own: only a read the dialog depends on is an error.
        if (live && !given) setLoadError(t(tourFailureKey(error)));
      } finally {
        if (live) setLoading(false);
      }
    };
    void read();
    return () => {
      live = false;
    };
    // `t` and `text` are read once per request; a language switch does not re-read it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey, zone]);

  const fromMs = from.ms;
  const untilMs = until.ms;
  const valid = fromMs !== null && untilMs !== null && untilMs > fromMs;
  const overnight = valid && localDay(fromMs, zone) !== localDay(untilMs - 1, zone);

  const save = async () => {
    if (!valid) return;
    setSaving(true);
    setSaveError(null);
    try {
      const made = await travTrackTourApi.create({ fromMs, untilMs, name: name.trim(), vehicle });
      navigate(
        made.kind === "roadtrip" ? `/roadtrips/${made.route.id}` : `/tours/${made.route.id}`
      );
    } catch (error) {
      logger.warn("Tour from track: saving failed", error);
      setSaveError(t(tourFailureKey(error)));
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={text("title")}
      busy={saving}
      maxWidth={560}
      dismissLabel={text("cancel")}
      closeLabel={text("close")}
      action={
        <Button
          variant="primary"
          disabled={loading || saving || !valid || name.trim() === ""}
          onClick={() => void save()}
          data-testid="tour-from-track-save"
        >
          {saving ? text("saving") : text("save")}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        {loading && (
          <p className="t-caption" role="status">
            {text("loading")}
          </p>
        )}
        {loadError && <InlineError>{loadError}</InlineError>}
        {hint?.source && request.kind !== "span" && (
          <p className="t-caption" data-testid="tour-from-track-source">
            {text(`source.${hint.source}`)}
          </p>
        )}
        <div className="flex flex-wrap gap-3">
          <label className="flex flex-col gap-1">
            <span className="label">{text("start")}</span>
            <DateField
              kind="datetime-local"
              value={from.local}
              onChange={(e) => setFromClock(edited(e.target.value, zone))}
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="label">{text("end")}</span>
            <DateField
              kind="datetime-local"
              value={until.local}
              onChange={(e) => setUntilClock(edited(e.target.value, zone))}
            />
          </label>
        </div>
        {!loading && !valid && (
          <p className="t-caption" role="alert">
            {text("spanInvalid")}
          </p>
        )}
        <label className="flex flex-col gap-1">
          <span className="label">{text("vehicle")}</span>
          <select
            className="input"
            value={vehicle}
            onChange={(e) => setVehicle(e.target.value as RoadtripVehicle)}
            data-testid="tour-from-track-vehicle"
          >
            {ROADTRIP_VEHICLES.map((v) => (
              <option key={v} value={v}>
                {t(`roadtrips:vehicle.${v}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="label">{text("name")}</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <p className="t-caption">{text("stations")}</p>
        {hint?.privacyCut && (
          <p className="t-caption" data-testid="tour-from-track-privacy">
            {text("privacyCut")}
          </p>
        )}
        {overnight && <p className="t-caption">{text("becomesRoadtrip")}</p>}
        {saveError && <InlineError>{saveError}</InlineError>}
      </div>
    </Dialog>
  );
}
