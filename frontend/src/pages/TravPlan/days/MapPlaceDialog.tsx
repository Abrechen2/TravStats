import { useEffect, useId, useState } from "react";
import { Button, Dialog, EmptyState, Field, Input } from "../../../components/ui";
import { useTranslation } from "../../../hooks/useTranslation";
import type { PlanPlace } from "../../../lib/api/travplan";
import { logger } from "../../../lib/logger";
import { entryRecord, type PlanCtx } from "../planContext";
import { planDay } from "../format";
import { PlanActions, PlanNotice } from "../planLayout";
import { addNightOps } from "../route/addNight";
import { MAX_STATION_NIGHTS } from "../route/routeModel";
import { nearbyPlaces, resolvePlace } from "../route/nearbyPlaces";
import { effectiveTripType, firstNightKind } from "../create/tripType";

export type MapAction =
  | { kind: "move"; stationId: string; at: { lat: number; lon: number } }
  | { kind: "night"; day: string; at: { lat: number; lon: number } };

type Lookup =
  | { state: "loading" }
  | { state: "done"; places: PlanPlace[] }
  | { state: "failed"; reason: "degraded" | "error" };

/**
 * What the map was touched for, in named places (spec 2026-11-28 §4.3): a dragged night picks
 * where it now is, a tap on the map offers "Hier übernachten" for an open day. The names come from
 * the instance's own geocoder; nothing is written until a place is picked.
 */
export function MapPlaceDialog({
  ctx,
  action,
  lastDay,
  onClose,
}: {
  ctx: PlanCtx;
  action: MapAction;
  lastDay: string;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation("travplan"),
    uid = useId(),
    language = i18n?.language?.startsWith("en") ? "en" : "de",
    [lookup, setLookup] = useState<Lookup>({ state: "loading" }),
    [nights, setNights] = useState(1),
    [writing, setWriting] = useState(false);
  const station =
    action.kind === "move" ? ctx.state.stations.find((s) => s.id === action.stationId) : null;

  useEffect(() => {
    let live = true;
    nearbyPlaces(action.at.lat, action.at.lon, language)
      .then((r) => {
        if (!live) return;
        setLookup(
          r.degraded ? { state: "failed", reason: "degraded" } : { state: "done", places: r.places }
        );
      })
      .catch((cause: unknown) => {
        logger.warn("Reverse place lookup failed", cause);
        if (live) setLookup({ state: "failed", reason: "error" });
      });
    return () => {
      live = false;
    };
  }, [action.at.lat, action.at.lon, language]);

  async function pick(hit: PlanPlace) {
    setWriting(true);
    const place = await resolvePlace(hit, language);
    if (action.kind === "move" && station) {
      const ok = await ctx.mutate({
        type: "upsert",
        collection: "stations",
        value: entryRecord({ ...station, place, title: place.name }),
      });
      setWriting(false);
      if (ok) onClose();
      return;
    }
    if (action.kind === "night") {
      const kind = firstNightKind(effectiveTripType(ctx.state));
      for (const op of addNightOps(
        ctx.state,
        ctx.plan.schedule,
        action.day,
        place,
        nights,
        kind,
        lastDay
      ))
        if (!(await ctx.mutate(op))) {
          setWriting(false);
          return;
        }
      onClose();
    }
  }

  const title =
    action.kind === "move"
      ? t("days.map.moveTitle", { place: station?.title ?? "" })
      : t("days.map.nightTitle", { day: planDay(action.day) });
  return (
    <Dialog open onClose={onClose} busy={writing} title={title} maxWidth={560}>
      <div className="flex flex-col" style={{ gap: "var(--ts-space-lg)" }}>
        {action.kind === "night" && (
          <Field label={t("days.nights")} htmlFor={uid + "-nights"}>
            <Input
              id={uid + "-nights"}
              type="number"
              min={1}
              max={MAX_STATION_NIGHTS}
              value={nights}
              onChange={(e) => setNights(Math.max(1, Math.trunc(Number(e.target.value) || 1)))}
            />
          </Field>
        )}
        {lookup.state === "loading" && <EmptyState kind="pending" title={t("days.map.looking")} />}
        {lookup.state === "failed" && (
          <PlanNotice tone="bad">{t("days.map." + lookup.reason)}</PlanNotice>
        )}
        {lookup.state === "done" && !lookup.places.length && (
          <p className="t-body">{t("days.map.nothing")}</p>
        )}
        {lookup.state === "done" && lookup.places.length > 0 && (
          <div className="flex flex-col" style={{ gap: "var(--ts-space-sm)" }}>
            <span className="t-label">{t("days.map.pick")}</span>
            {lookup.places.map((p) => (
              <Button
                key={`${p.name}:${p.lat}:${p.lon}`}
                disabled={writing || ctx.busy}
                onClick={() => void pick(p)}
              >
                {p.name}
                {p.country ? ` · ${p.country}` : ""}
              </Button>
            ))}
          </div>
        )}
        <PlanActions>
          <Button disabled={writing} onClick={onClose}>
            {t("cancel")}
          </Button>
        </PlanActions>
      </div>
    </Dialog>
  );
}
