import { useCallback, useEffect, useRef, useState } from "react";
import type { JSX } from "react";
import { Link } from "react-router-dom";
import { useCoarsePointer } from "../../../hooks/useCoarsePointer";
import { useTranslation } from "../../../hooks/useTranslation";
import { trackErrorKey } from "../../../lib/api/travtrack";
import {
  travTrackLegsApi,
  type TravTrackStop,
  type TravTrackStopIdentity,
} from "../../../lib/api/travtrackLegs";
import { logger } from "../../../lib/logger";
import { loadStopIdentity } from "../../../lib/travtrackStopIdentity";
import TrackStopPlaceSearch from "./TrackStopPlaceSearch";
import TrackStopToPlaces from "./TrackStopToPlaces";
import { isHomeStop } from "./trackLegFormat";
import { pillStyle } from "./trackMapStyle";
import { Icon } from "../../../components/ui/Icon";
import InlineError from "../../../components/ui/InlineError";

/**
 * The name of a stop (spec 2026-11-03-travtrack-legs, "As built — stop
 * places"): the name the owner accepted, or — fetched lazily once the stop is
 * on screen — the probable place with "Übernehmen" and "Andere Vorschläge".
 * Accepting is stored on the server. A failed lookup is shown as itself: a
 * request that failed, a geocoder that was down and a place that is simply
 * not there are three different sentences.
 */

type Lookup =
  | { state: "idle" | "loading" }
  | { state: "failed" }
  | { state: "ready"; identity: TravTrackStopIdentity };

function useVisible<T extends Element>(): [React.RefObject<T | null>, boolean] {
  const ref = useRef<T | null>(null);
  const [seen, setSeen] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const node = ref.current;
    if (seen || !node) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        setSeen(true);
        observer.disconnect();
      }
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [seen]);
  return [ref, seen];
}

/** The calendar day (`YYYY-MM-DD`) the stop began on, in the day's zone. */
const stopDay = (ms: number, zone: string): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(ms);

export default function TrackStopPlace({
  stop,
  zone,
  onChanged,
}: {
  stop: TravTrackStop;
  /** The day's zone. Given only where "In Orte übernehmen" is offered (the stop card). */
  zone?: string;
  /** Called after a name was stored or removed, so the day can be read again. */
  onChanged?: () => void;
}): JSX.Element {
  const { t } = useTranslation(["track"]);
  const coarse = useCoarsePointer();
  const [ref, visible] = useVisible<HTMLDivElement>();
  const [accepted, setAccepted] = useState<string | null | undefined>(undefined);
  const [lookup, setLookup] = useState<Lookup>({ state: "idle" });
  const [others, setOthers] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  // `undefined`: the server's word (`stop.place`) stands; otherwise what was just stored.
  const name = accepted === undefined ? (stop.place?.name ?? null) : accepted;
  // The server's word wins again once the day was read afresh.
  const serverName = stop.place?.name ?? null;
  useEffect(() => setAccepted(undefined), [serverName]);

  const ask = useCallback(() => {
    setLookup({ state: "loading" });
    loadStopIdentity(stop).then(
      (identity) => setLookup({ state: "ready", identity }),
      (err: unknown) => {
        logger.warn("TravTrack stop place could not be looked up", err);
        setLookup({ state: "failed" });
      }
    );
  }, [stop]);

  // The background run already named the stop: its answer is shown as it is, and the lookup
  // (Photon + Overpass, slow while Overpass is down) runs only when the owner asks for others.
  const precomputed = stop.stayRef?.name ?? null;
  useEffect(() => {
    if (name === null && precomputed === null && visible) ask();
  }, [name, precomputed, visible, ask]);

  const store = async (place: { name: string; lat?: number; lon?: number } | null) => {
    setBusy(true);
    setFailure(null);
    try {
      const saved = await travTrackLegsApi.setStopPlace(
        { fromMs: stop.fromMs, untilMs: stop.untilMs },
        place
      );
      setAccepted(saved.place?.name ?? null);
      setOthers(false);
      onChanged?.();
    } catch (err: unknown) {
      logger.warn("TravTrack stop place could not be stored", err);
      const key = trackErrorKey(err);
      setFailure(key);
      // The stop is gone (the points changed): read the day again, as the leg editor does.
      if (key === "track:errors.stopGone") onChanged?.();
    } finally {
      setBusy(false);
    }
  };

  const height = coarse ? 44 : 36;
  const identity = lookup.state === "ready" ? lookup.identity : null;
  const probable = identity?.probable ?? null;
  const known = identity?.known[0];
  const probableName = probable?.name ?? precomputed;
  // The owner's own places first (all of them, not only the probable one), then the geocoder's.
  const options = identity
    ? [
        ...identity.known.map((k) => ({
          name: k.name,
          lat: k.lat,
          lon: k.lon,
          distanceM: k.distanceM,
        })),
        ...identity.candidates.filter(
          (c) => !identity.known.some((k) => k.name.toLowerCase() === c.name.toLowerCase())
        ),
      ]
    : [];
  const candidatePlace = (c: { name: string; lat: number; lon: number }) => ({
    name: c.name,
    lat: c.lat,
    lon: c.lon,
  });

  // A fixed place or a lodging names the stop on the server's word; only an accepted name can be taken back.
  const derivedSource =
    accepted === undefined && stop.place && stop.place.source !== "accepted"
      ? stop.place.source
      : null;
  // A suggested venue brings its own position; otherwise the stop's anchor stands in.
  const transferPoint =
    (name === null && identity?.candidates.find((c) => c.name === probable?.name)) || stop.anchor;
  const foldCount = stop.folded?.fixCount ?? 0;

  let body: JSX.Element;
  // A place visit the owner holds for the stop (an accepted suggestion, say) links to that visit.
  const visitHref =
    derivedSource === "visit" && stop.place?.placeId
      ? `/places/${encodeURIComponent(stop.place.placeId)}${
          stop.place.placeVisitId ? `#visit-${stop.place.placeVisitId}` : ""
        }`
      : null;
  if (derivedSource !== null && name !== null) {
    const home = accepted === undefined && isHomeStop(stop);
    const label = home ? t("track:stop.place.home") : t("track:stop.place.accepted", { name });
    body = (
      <div className="flex flex-wrap items-center gap-2">
        <span className="t-body" style={{ fontWeight: 600 }} data-testid="track-stop-place-name">
          {home && (
            <Icon name="house" size={16} style={{ marginRight: 4, verticalAlign: "-2px" }} />
          )}
          {visitHref ? (
            <Link to={visitHref} className="underline" data-testid="track-stop-place-visit">
              {label}
            </Link>
          ) : (
            label
          )}
        </span>
        {!home && (
          <span className="t-caption" data-testid="track-stop-place-source">
            {t(`track:stop.place.${derivedSource}`)}
          </span>
        )}
        {foldCount > 0 ? (
          <span className="t-caption" data-testid="track-stop-folded">
            {t("track:stop.place.folded", { count: foldCount })}
          </span>
        ) : null}
      </div>
    );
  } else if (name !== null) {
    body = (
      <div className="flex flex-wrap items-center gap-2">
        <span className="t-body" style={{ fontWeight: 600 }} data-testid="track-stop-place-name">
          {t("track:stop.place.accepted", { name })}
        </span>
        <button
          type="button"
          className="underline t-caption"
          disabled={busy}
          onClick={() => void store(null)}
          data-testid="track-stop-place-remove"
          style={{ minHeight: height }}
        >
          {t("track:stop.place.remove")}
        </button>
      </div>
    );
  } else if (precomputed !== null && lookup.state === "idle") {
    body = (
      <div className="flex flex-wrap items-center gap-2">
        <span className="t-body" data-testid="track-stop-place-probable">
          {t("track:stop.place.probable", { name: precomputed })}
        </span>
        <button
          type="button"
          disabled={busy}
          onClick={() => void store({ name: precomputed })}
          data-testid="track-stop-place-accept"
          style={pillStyle(true, height)}
        >
          {t(busy ? "track:stop.place.accepting" : "track:stop.place.accept")}
        </button>
        <button
          type="button"
          className="underline t-caption"
          onClick={() => {
            setOthers(true);
            ask();
          }}
          data-testid="track-stop-place-others"
          style={{ minHeight: height }}
        >
          {t("track:stop.place.others")}
        </button>
      </div>
    );
  } else if (lookup.state === "failed") {
    body = (
      <InlineError>
        {t("track:stop.place.failed")}{" "}
        <button type="button" className="underline" onClick={ask} style={{ minHeight: height }}>
          {t("track:stop.place.retry")}
        </button>
      </InlineError>
    );
  } else if (!identity) {
    body = (
      <p className="t-caption" data-testid="track-stop-place-loading">
        {t("track:stop.place.loading")}
      </p>
    );
  } else {
    const down = identity.geocoder === "degraded" || identity.candidatesState === "degraded";
    body = (
      <div className="flex flex-col gap-1">
        {probable ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="t-body" data-testid="track-stop-place-probable">
              {t("track:stop.place.probable", { name: probable.name })}
              {probable.source === "known" ? ` · ${t("track:stop.place.known")}` : ""}
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void store(
                  known && probable.source === "known"
                    ? candidatePlace(known)
                    : {
                        name: probable.name,
                        ...(identity.candidates[0]?.name === probable.name
                          ? candidatePlace(identity.candidates[0])
                          : {}),
                      }
                )
              }
              data-testid="track-stop-place-accept"
              style={pillStyle(true, height)}
            >
              {t(busy ? "track:stop.place.accepting" : "track:stop.place.accept")}
            </button>
          </div>
        ) : (
          <p className="t-caption" data-testid="track-stop-place-none">
            {t(
              identity.lookup === "off"
                ? "track:stop.place.suggestionsOff"
                : down
                  ? "track:stop.place.unavailable"
                  : "track:stop.place.none"
            )}
          </p>
        )}
        {probable && down && (
          <p className="t-caption" data-testid="track-stop-place-degraded">
            {t("track:stop.place.partial")}
          </p>
        )}
        {options.length > 0 && (
          <>
            <button
              type="button"
              className="underline t-caption self-start"
              aria-expanded={others}
              onClick={() => setOthers((o) => !o)}
              data-testid="track-stop-place-others"
              style={{ minHeight: height }}
            >
              {t(others ? "track:stop.place.hideOthers" : "track:stop.place.others")}
            </button>
            {others && (
              <ul className="flex flex-col gap-1" data-testid="track-stop-place-candidates">
                {options.map((c) => (
                  <li key={`${c.name}-${c.lat}-${c.lon}`} className="flex items-center gap-2">
                    <span className="t-caption flex-1">
                      {c.name} · {t("track:stop.place.distance", { m: c.distanceM })}
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void store(candidatePlace(c))}
                      data-testid="track-stop-place-candidate-accept"
                      style={pillStyle(false, height)}
                    >
                      {t("track:stop.place.accept")}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    );
  }

  return (
    <div ref={ref} className="flex flex-col gap-1" data-testid="track-stop-place">
      {body}
      {name === null && (
        <TrackStopPlaceSearch
          busy={busy}
          height={height}
          anchor={stop.anchor}
          onStore={(p) => void store(p)}
        />
      )}
      {zone && (name !== null || probableName) && (
        <TrackStopToPlaces
          key={`${name ?? probableName ?? ""}|${stop.place?.lat ?? ""}|${stop.place?.lon ?? ""}`}
          name={name ?? probableName ?? ""}
          lat={stop.place?.lat ?? transferPoint.lat}
          lon={stop.place?.lon ?? transferPoint.lon}
          day={stopDay(stop.fromMs, zone)}
          height={height}
        />
      )}
      {failure && <InlineError>{t(failure)}</InlineError>}
    </div>
  );
}
