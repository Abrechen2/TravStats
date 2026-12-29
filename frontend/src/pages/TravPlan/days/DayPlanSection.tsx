import { useStageRouting } from "../route/useStageRouting";
import { FindingCards } from "../sections/FindingCards";
import { JourneyDialog } from "./JourneyDialog";
import { effectiveTripType } from "../create/tripType";
import { useState } from "react";
import { Button, EmptyState } from "../../../components/ui";
import { useTranslation } from "../../../hooks/useTranslation";
import { entryRecord, type PlanCtx } from "../planContext";
import { StageEditor } from "../route/StageEditor";
import { planDay } from "../format";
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
    [journeyDay, setJourneyDay] = useState<string | null>(null),
    camper = effectiveTripType(state) === "motorhome",
    unplanned = dayPlan.days.slice(0, -1).filter((d) => !d.night && !d.aboard),
    crossings = dayPlan.days.flatMap((d) => d.legs.filter((l) => l.stage.mode === "ferry")),
    pending = crossings.filter(
      (l) => !state.bookings.some((b) => b.id === l.stage.bookingId && !b.placeholder)
    ),
    [editStage, setEditStage] = useState<string | null>(null),
    [addingNight, setAddingNight] = useState<string | null>(null),
    stage = state.stages.find((g) => g.id === editStage);
  const { routing, recalc, dialog } = useStageRouting(ctx);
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
      {dialog}
      {camper && (
        <div
          className="flex flex-col gap-2"
          style={{
            padding: "var(--ts-space-lg)",
            border: "thin solid var(--ts-border)",
            borderRadius: "var(--ts-radius-card)",
            background: "var(--ts-surface)",
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong className="t-card-title">
              {t("camper.summary", { days: days.length, nights: unplanned.length })}
            </strong>
            <Button
              variant="primary"
              disabled={ctx.busy}
              onClick={() => setJourneyDay(selectedDay ?? unplanned[0]?.day ?? days[0])}
            >
              {t("camper.add")}
            </Button>
          </div>
          <p className="t-caption">
            {t("camper.progress", { ferries: crossings.length, pending: pending.length })}
          </p>
          <FindingCards
            ctx={ctx}
            only={[
              "scheduleConflict",
              "ferryConnection",
              "dayTripOutside",
              "longDrive",
              "driveSplit",
            ]}
          />
          <div className="flex flex-wrap items-center gap-2">
            {state.stations.length > 0 && (
              <PlanLink to={prefix + "/workspace"}>{t("camper.detail")}</PlanLink>
            )}
            {unplanned[0] && (
              <Button disabled={ctx.busy} onClick={() => setAddingNight(unplanned[0].day)}>
                {t("camper.nextNight", { day: planDay(unplanned[0].day) })}
              </Button>
            )}
            {pending[0] && ctx.dropBooking && (
              <Button
                disabled={ctx.busy}
                onClick={() => ctx.dropBooking?.({ kind: "stage", stageId: pending[0].stage.id })}
              >
                {t("camper.ticket", { place: pending[0].to.title })}
              </Button>
            )}
          </div>
        </div>
      )}
      {journeyDay && (
        <JourneyDialog ctx={ctx} initialDay={journeyDay} onClose={() => setJourneyDay(null)} />
      )}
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
          lookup={camper && ctx.dropBooking ? { routing, recalc } : undefined}
          onAddNight={setAddingNight}
          onJourney={camper ? setJourneyDay : undefined}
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
          ticket={
            stage.mode === "ferry" &&
            state.bookings.some((b) => b.id === stage.bookingId && !b.placeholder)
          }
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
