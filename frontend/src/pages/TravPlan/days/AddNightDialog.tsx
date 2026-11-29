import { useId, useState } from "react";
import { Button, Dialog, Field, Input } from "../../../components/ui";
import { useTranslation } from "../../../hooks/useTranslation";
import type { PlanPlace } from "../../../lib/api/travplan";
import { writeAll, type PlanCtx } from "../planContext";
import { MAX_STATION_NIGHTS } from "../route/routeModel";
import { planDay } from "../format";
import { PlanActions } from "../planLayout";
import { PlacePicker } from "../route/PlacePicker";
import { addNightOps } from "../route/addNight";
import { effectiveTripType, firstNightKind } from "../create/tripType";

/** What the nights field may hold: 1 to the most one place can have. */
export const clampNights = (raw: string) =>
  Math.min(MAX_STATION_NIGHTS, Math.max(1, Math.trunc(Number(raw) || 1)));

/**
 * "Where do we sleep from this day?": a place and how many nights. The place goes onto the route
 * in date order (spec 2026-11-28 §4.4); writing stops at the first operation that fails, and the
 * dialog stays open so the reason shown by the plan is next to it.
 */
export function AddNightDialog({
  day,
  number,
  lastDay,
  ctx,
  onClose,
}: {
  day: string;
  number: number;
  lastDay: string;
  ctx: PlanCtx;
  onClose: () => void;
}) {
  const { t } = useTranslation("travplan"),
    uid = useId(),
    [nights, setNights] = useState(1),
    [writing, setWriting] = useState(false);
  async function take(place: PlanPlace) {
    setWriting(true);
    const kind = firstNightKind(effectiveTripType(ctx.state)),
      ops = addNightOps(ctx.state, ctx.plan.schedule, day, place, nights, kind, lastDay);
    if (!(await writeAll(ctx, ops, t("days.nightAdded", { place: place.name })))) {
      setWriting(false);
      return;
    }
    onClose();
  }
  return (
    <Dialog
      open
      onClose={onClose}
      busy={writing}
      title={t("days.addNightTitle", { n: number, day: planDay(day) })}
      maxWidth={560}
    >
      <div className="flex flex-col" style={{ gap: "var(--ts-space-lg)" }}>
        <Field label={t("days.nights")} htmlFor={uid + "-nights"}>
          <Input
            id={uid + "-nights"}
            type="number"
            min={1}
            max={MAX_STATION_NIGHTS}
            value={nights}
            onChange={(e) => setNights(clampNights(e.target.value))}
          />
        </Field>
        <PlacePicker label={t("days.nightSearch")} autoFocus onPick={(p) => void take(p)} />
        <PlanActions>
          <Button disabled={writing} onClick={onClose}>
            {t("cancel")}
          </Button>
        </PlanActions>
      </div>
    </Dialog>
  );
}
