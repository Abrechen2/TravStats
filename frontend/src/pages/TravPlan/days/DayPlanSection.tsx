import { useState } from "react";
import { Button, EmptyState } from "../../../components/ui";
import { useTranslation } from "../../../hooks/useTranslation";
import { entryRecord, type PlanCtx } from "../planContext";
import { StageEditor } from "../route/StageEditor";
import { PlanLink, PlanNotice } from "../planLayout";
import { buildDayPlan, type DayRow } from "./dayPlan";
import { DayCard, type NightPosition } from "./DayCard";
import { AddNightDialog } from "./AddNightDialog";

/** For each day with a night: which night of that stay it is. */
export function nightPositions(rows: DayRow[]): (NightPosition | null)[] {
  return rows.map((row, i) => {
    if (!row.night) return null;
    let first = i;
    while (first > 0 && rows[first - 1].night?.id === row.night.id) first--;
    let end = i;
    while (end < rows.length - 1 && rows[end + 1].night?.id === row.night.id) end++;
    return { index: i - first + 1, of: end - first + 1 };
  });
}

/**
 * The trip day by day, every day on its own (spec 2026-11-28 §4.3): the journey travelled, what
 * is planned, and where the night is spent. A day without a night offers "+ Übernachtung"; a day
 * the route cannot place yet says so instead of borrowing the night before.
 */
export function DayPlanSection({
  ctx,
  selectedDay = null,
  onSelect,
}: {
  ctx: PlanCtx;
  selectedDay?: string | null;
  onSelect?: (day: string) => void;
}) {
  const { t } = useTranslation("travplan"),
    { state, plan, days, prefix } = ctx,
    dayPlan = buildDayPlan(state, plan.schedule, days),
    positions = nightPositions(dayPlan.days),
    [editStage, setEditStage] = useState<string | null>(null),
    [addingNight, setAddingNight] = useState<string | null>(null),
    stage = state.stages.find((g) => g.id === editStage);
  if (!days.length)
    return (
      <EmptyState
        title={t("days.noDates")}
        description={t("days.noDatesHint")}
        action={
          ctx.editTrip ? (
            <Button variant="primary" onClick={ctx.editTrip}>
              {t("days.setDates")}
            </Button>
          ) : undefined
        }
      />
    );
  return (
    <div className="flex flex-col" style={{ gap: "var(--ts-space-md)" }}>
      {dayPlan.undated.length > 0 && (
        <PlanNotice>
          {t("days.undated", {
            places: [...new Set(dayPlan.undated.map((s) => s.title))].join(", "),
          })}{" "}
          <PlanLink to={prefix + "/workspace"}>{t("days.toRoute")}</PlanLink>
        </PlanNotice>
      )}
      {dayPlan.days.map((row, i) => (
        <DayCard
          key={row.day}
          row={row}
          number={i + 1}
          last={i === days.length - 1}
          position={positions[i]}
          selected={selectedDay === row.day}
          ctx={ctx}
          onEditLeg={setEditStage}
          onAddNight={setAddingNight}
          onSelect={(day) => onSelect?.(day)}
        />
      ))}
      {addingNight && (
        <AddNightDialog
          day={addingNight}
          number={days.indexOf(addingNight) + 1}
          lastDay={days[days.length - 1]}
          ctx={ctx}
          onClose={() => setAddingNight(null)}
        />
      )}
      {stage && (
        <StageEditor
          key={stage.id}
          stage={stage}
          title={t("route.stage.edit")}
          busy={ctx.busy}
          onClose={() => setEditStage(null)}
          onSave={(value) =>
            ctx.mutate({ type: "upsert", collection: "stages", value: entryRecord(value) })
          }
        />
      )}
    </div>
  );
}
