import { useEffect, useState } from "react";
import type { JSX } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { railApi } from "../../lib/api/rail";
import { logger } from "../../lib/logger";
import { MAX_RAIL_VIA_STOPS, type RailJourney, type RailViaStop } from "../../types/rail";
import Button from "../ui/Button";
import InlineError from "../ui/InlineError";
import { INPUT_CLASS } from "./railFormFields";
import { EMPTY_STATION, type RailStationDraft } from "./RailStationField";
import { StationPicker } from "./StationPicker";
import { canAddViaStop, moveViaStop, removeViaStop, viaStopFromStation } from "./railViaStops";

interface Props {
  /** What the user set; null = untouched, the stored list shows. */
  value: RailViaStop[] | null;
  onChange: (next: RailViaStop[]) => void;
  /** The ride being edited; a new ride has no stored list. */
  journey: RailJourney | null;
}

const NO_STOPS: RailViaStop[] = [];

type Stored = { kind: "ready"; list: RailViaStop[] } | { kind: "loading" } | { kind: "error" };

/**
 * "Strecke anpassen" (forgejo#449): the points the line is routed through
 * between the two stations, entered with the form's own station search. Folded
 * by default and nowhere else on screen. The list reaches the server only once
 * touched; an edit opened from the logbook list (which omits the stored list)
 * reads it first, because adding to an unknown list would overwrite it.
 */
export function RailViaStopsSection({ value, onChange, journey }: Props): JSX.Element {
  const { t } = useTranslation(["rail"]);
  const known = journey === null ? NO_STOPS : journey.viaStops;
  const [stored, setStored] = useState<Stored>(
    known === undefined ? { kind: "loading" } : { kind: "ready", list: known ?? [] }
  );
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState<RailStationDraft>(EMPTY_STATION);
  const [pickerKey, setPickerKey] = useState(0);

  const journeyId = journey?.id;
  useEffect(() => {
    if (known !== undefined || journeyId === undefined) return;
    let cancelled = false;
    setStored({ kind: "loading" });
    railApi
      .get(journeyId)
      .then((detail) => {
        // An omitted field is "not known" (an older server), never "none".
        if (detail.viaStops === undefined) throw new Error("detail carries no viaStops");
        if (!cancelled) setStored({ kind: "ready", list: detail.viaStops ?? [] });
      })
      .catch((err: unknown) => {
        logger.error("RailViaStopsSection: stored via-stops not loaded", err);
        if (!cancelled) setStored({ kind: "error" });
      });
    return (): void => {
      cancelled = true;
    };
  }, [journeyId, known, attempt]);

  const list = value ?? (stored.kind === "ready" ? stored.list : []);
  const editable = value !== null || stored.kind === "ready";
  const candidate = viaStopFromStation(pending);

  const add = (): void => {
    if (!candidate || !canAddViaStop(list)) return;
    onChange([...list, candidate]);
    setPending(EMPTY_STATION);
    setPickerKey((k) => k + 1);
  };

  return (
    <details className="mb-4 rounded-md border border-border bg-(--bg-surface)/50 p-3">
      <summary className="cursor-pointer text-sm font-medium text-(--text-primary)">
        {t("rail:via.title")}
        {list.length > 0 ? ` (${list.length})` : ""}
      </summary>
      <div className="mt-3 space-y-3" data-testid="rail-via-section">
        <p className="t-caption">{t("rail:via.hint", { max: MAX_RAIL_VIA_STOPS })}</p>
        {stored.kind === "loading" && value === null && (
          <p className="t-caption" role="status">
            {t("rail:via.loading")}
          </p>
        )}
        {stored.kind === "error" && value === null && (
          <div className="space-y-1">
            <InlineError>{t("rail:via.loadError")}</InlineError>
            <Button variant="secondary" onClick={(): void => setAttempt((n) => n + 1)}>
              {t("rail:via.retry")}
            </Button>
          </div>
        )}
        {editable && (
          <>
            {list.length > 0 && (
              <ol className="space-y-2" aria-label={t("rail:via.listLabel")}>
                {list.map((stop, index) => {
                  const name = stop.name ?? `${stop.lat.toFixed(4)}, ${stop.lon.toFixed(4)}`;
                  return (
                    <li
                      key={`${index}-${stop.lat}-${stop.lon}`}
                      className="flex items-center gap-2 text-sm"
                    >
                      <span className="min-w-0 flex-1 truncate">{name}</span>
                      <Button
                        variant="secondary"
                        disabled={index === 0}
                        aria-label={t("rail:via.up", { name })}
                        onClick={(): void => onChange(moveViaStop(list, index, -1))}
                      >
                        ↑
                      </Button>
                      <Button
                        variant="secondary"
                        disabled={index === list.length - 1}
                        aria-label={t("rail:via.down", { name })}
                        onClick={(): void => onChange(moveViaStop(list, index, 1))}
                      >
                        ↓
                      </Button>
                      <Button
                        variant="secondary"
                        aria-label={t("rail:via.remove", { name })}
                        onClick={(): void => onChange(removeViaStop(list, index))}
                      >
                        {t("rail:via.removeShort")}
                      </Button>
                    </li>
                  );
                })}
              </ol>
            )}
            {canAddViaStop(list) ? (
              <div className="space-y-2">
                <StationPicker
                  key={pickerKey}
                  label={t("rail:via.pickerLabel")}
                  idPrefix="rail-via"
                  value={pending}
                  onChange={setPending}
                  onValidityChange={(valid): void => {
                    // A refused coordinate must not leave the last good one addable.
                    if (!valid) setPending((p) => ({ ...p, lat: null, lon: null }));
                  }}
                  inputClassName={INPUT_CLASS}
                />
                <Button variant="secondary" disabled={candidate === null} onClick={add}>
                  {t("rail:via.add")}
                </Button>
              </div>
            ) : (
              <p className="t-caption" role="status">
                {t("rail:via.limit", { max: MAX_RAIL_VIA_STOPS })}
              </p>
            )}
          </>
        )}
      </div>
    </details>
  );
}
