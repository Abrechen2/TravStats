import { Button, Card, Pill } from "../../../components/ui";
import { Icon } from "../../../components/ui/Icon";
import type { DropTarget } from "../drop/matchBooking";
import { useTranslation } from "../../../hooks/useTranslation";
import { entryRecord, type PlanCtx } from "../planContext";
import { newEntry } from "../editorModel";
import { PlanCheck } from "../PlanParts";
import { NightStepper } from "../route/NightStepper";
import { planDay } from "../format";
import { formatMinutes, nightTone, stageTone } from "../route/routeModel";
import { TONE } from "../route/RouteTimeline";
import { assignIdeaToDay } from "../ideaAssignment";
import { cruisePort, type DayLeg, type DayRow } from "./dayPlan";
import { effectiveTripType } from "../create/tripType";
import { IdeaPicker, unplannedIdeas } from "./IdeaPicker";
import { ItemLine } from "./ItemLine";
import { QuickStop } from "./QuickStop";

function LegLine({ leg, ctx, onEdit }: { leg: DayLeg; ctx: PlanCtx; onEdit: () => void }) {
  const { t } = useTranslation("travplan"),
    tone = stageTone(leg.stage, ctx.state.bookings),
    km = leg.stage.distanceKm === null ? null : `${Math.round(leg.stage.distanceKm)} km`,
    time = formatMinutes(leg.stage.durationMinutes);
  return (
    <li className="flex flex-wrap items-center" style={{ gap: "var(--ts-space-sm)" }}>
      <Button
        disabled={ctx.busy}
        aria-label={t("days.editLeg", { from: leg.from.title, to: leg.to.title })}
        onClick={onEdit}
      >
        {t("route.mode." + leg.stage.mode)}: {leg.from.title} → {leg.to.title}
      </Button>
      <span className="t-caption">
        {[km, time].filter(Boolean).join(" · ") || t("days.notMeasured")}
      </span>
      <Pill color={TONE[tone].color} dashed={TONE[tone].dashed}>
        {t("route.tone." + tone)}
      </Pill>
      {ctx.dropBooking && tone !== "booked" && (
        <AttachButton
          ctx={ctx}
          label={`${leg.from.title} → ${leg.to.title}`}
          target={{ kind: "stage", stageId: leg.stage.id }}
        />
      )}
    </li>
  );
}

/** "Buchung" on a night or journey: the drop dialog, aimed at that row. */
function AttachButton({ ctx, label, target }: { ctx: PlanCtx; label: string; target: DropTarget }) {
  const { t } = useTranslation("travplan");
  return (
    <Button
      disabled={ctx.busy}
      aria-label={t("drop.attachTo", { target: label })}
      onClick={() => ctx.dropBooking?.(target)}
    >
      <Icon name="upload" size={14} /> {t("drop.attach")}
    </Button>
  );
}

/** Which night of a stay this day is: the first one carries the stepper, the others say "2/3". */
export interface NightPosition {
  index: number;
  of: number;
}

/**
 * One day of the trip: the journey on it, what is planned, and where the night is spent. A day
 * without a night says so and offers to add one; the last day is the way home.
 */
export function DayCard({
  row,
  number,
  last,
  position,
  selected,
  ctx,
  onEditLeg,
  onAddNight,
  onSelect,
}: {
  row: DayRow;
  number: number;
  last: boolean;
  position: NightPosition | null;
  selected: boolean;
  ctx: PlanCtx;
  onEditLeg: (stageId: string) => void;
  onAddNight: (day: string) => void;
  onSelect: (day: string) => void;
}) {
  const { t } = useTranslation("travplan"),
    night = row.night,
    // An overnight crossing is the night: nothing left to find for it.
    aboard = row.aboard,
    cruise = effectiveTripType(ctx.state) === "cruise",
    port = cruise ? cruisePort(row) : null,
    // A file dropped on the day aims at its night, else at its first journey.
    hint: DropTarget | null = night
      ? { kind: "night", stationId: night.id }
      : row.legs[0]
        ? { kind: "stage", stageId: row.legs[0].stage.id }
        : null;
  return (
    <div
      id={"day-" + row.day}
      onDragOver={ctx.dropBooking ? (e) => e.preventDefault() : undefined}
      onDrop={
        ctx.dropBooking
          ? (e) => {
              const file = e.dataTransfer.files?.[0];
              if (!file) return;
              e.preventDefault();
              ctx.dropBooking?.(hint, file);
            }
          : undefined
      }
      style={{
        borderRadius: "var(--ts-radius-card)",
        outline: selected ? "medium solid var(--ts-accent)" : "none",
        outlineOffset: "var(--ts-space-xs)",
      }}
    >
      <Card>
        <div
          className="flex flex-wrap items-baseline justify-between"
          style={{ gap: "var(--ts-space-md)" }}
        >
          <h2 className="t-card-title">{planDay(row.day)}</h2>
          <span className="t-caption">
            {t("days.number", { n: number })}
            {row.seaDay ? " · " + t("days.seaDay") : ""}
            {port ? " · " + t("days.portDay", { place: port.title }) : ""}
            {row.free ? " · " + t("options.free") : ""}
          </span>
        </div>
        <ul
          className="flex flex-col"
          style={{ gap: "var(--ts-space-sm)", marginTop: "var(--ts-space-md)" }}
        >
          {row.legs.map((leg) => (
            <LegLine
              key={leg.stage.id}
              leg={leg}
              ctx={ctx}
              onEdit={() => onEditLeg(leg.stage.id)}
            />
          ))}
          {row.items.map((i) => (
            <ItemLine
              key={i.id}
              item={i}
              state={ctx.state}
              days={ctx.days}
              busy={ctx.busy}
              onWrite={(op) => void ctx.mutate(op)}
            />
          ))}
          {row.bookings.map((b) => (
            <li key={b.id} className="t-body">
              {b.time ? <span className="t-caption">{b.time} </span> : null}
              {b.title}
              <span className="t-caption">
                {" · "}
                {t(b.placeholder ? "route.tone.placeholder" : "route.tone.booked")}
              </span>
            </li>
          ))}
          {row.tasks.map((task) => (
            <li key={task.id}>
              <PlanCheck
                checked={task.done}
                disabled={ctx.busy}
                onChange={(done) =>
                  void ctx.mutate({
                    type: "upsert",
                    collection: "tasks",
                    value: entryRecord({ ...task, done }),
                  })
                }
              >
                {t("days.task", { title: task.title })}
              </PlanCheck>
            </li>
          ))}
        </ul>
        <div
          className="flex flex-wrap items-center"
          style={{ gap: "var(--ts-space-sm)", marginTop: "var(--ts-space-md)" }}
        >
          {last ? (
            <span className="t-body">{t("days.home")}</span>
          ) : night ? (
            <>
              <Button aria-pressed={selected} onClick={() => onSelect(row.day)}>
                {t("days.night", { place: night.title })}
              </Button>
              <Pill
                color={TONE[nightTone(night, ctx.state.bookings)].color}
                dashed={TONE[nightTone(night, ctx.state.bookings)].dashed}
              >
                {t("route.night." + night.night.kind)}
              </Pill>
              {ctx.dropBooking && position?.index === 1 && night.night.kind !== "booked" && (
                <AttachButton ctx={ctx} label={night.title} target={hint!} />
              )}
              {position && position.of > 1 && position.index > 1 && (
                <span className="t-caption">
                  {t("days.nightOf", { index: position.index, of: position.of })}
                </span>
              )}
            </>
          ) : aboard ? (
            <span className="t-body">
              {cruise
                ? t("days.aboardShip")
                : t("days.aboard", { mode: t("route.mode." + aboard.stage.mode) })}
            </span>
          ) : (
            <>
              <span className="t-body" style={{ color: "var(--ts-warn)" }}>
                {t("days.open")}
              </span>
              <Button disabled={ctx.busy} onClick={() => onAddNight(row.day)}>
                {t("days.addNight")}
              </Button>
            </>
          )}
          {!last && night && position?.index === 1 && (
            <NightStepper
              state={ctx.state}
              station={night}
              busy={ctx.busy}
              onWrite={(op) => void ctx.mutate(op)}
            />
          )}
          <Button
            disabled={ctx.busy}
            onClick={() =>
              ctx.edit("items", newEntry("items", ctx.state.timezone, ctx.state.currency, row.day))
            }
          >
            {t("days.addEntry")}
          </Button>
          <QuickStop
            vehicle={ctx.state.vehicle?.kind ?? null}
            busy={ctx.busy}
            onPick={(title, duration) =>
              ctx.edit("items", {
                ...newEntry("items", ctx.state.timezone, ctx.state.currency, row.day),
                title,
                duration,
              })
            }
          />
          <IdeaPicker
            day={row.day}
            ideas={unplannedIdeas(ctx.state)}
            busy={ctx.busy}
            onAssign={(ideaId, day) => {
              const op = assignIdeaToDay(ctx.state, ideaId, day);
              if (op) void ctx.mutate(op);
            }}
          />
        </div>
      </Card>
    </div>
  );
}
