import { clocksValid } from "./clockInput";
import { useId, useState, type FormEvent } from "react";
import { Button, Dialog, Field, Input, Select } from "../../../components/ui";
import DateField from "../../../components/ui/DateField";
import { useTranslation } from "../../../hooks/useTranslation";
import type { PlanBooking } from "../../../lib/api/travplan";
import { addDays } from "../../../shared/time";
import { planDay } from "../format";
import { PlanActions, PlanNotice } from "../planLayout";
import { writeAll, type PlanCtx } from "../planContext";
import { assignBooking } from "../drop/assignBooking";
import type { DayLeg } from "./dayPlan";

/** A reviewed ticket belongs to the planned crossing. It is not proof of travel. */
export function FerryBookingDialog({
  ctx,
  leg,
  day,
  onClose,
}: {
  ctx: PlanCtx;
  leg: DayLeg;
  day: string;
  onClose: () => void;
}) {
  const { t } = useTranslation("travplan"),
    uid = useId();
  const { from, to, stage } = leg;
  const planned = ctx.state.bookings.find((b) => b.id === stage.bookingId && b.placeholder);
  const [leaves, setLeaves] = useState(day),
    [arrives, setArrives] = useState(stage.overnight ? addDays(day, 1) : day),
    [time, setTime] = useState(stage.departTime ?? ""),
    [arrivalTime, setArrivalTime] = useState(""),
    [provider, setProvider] = useState(planned?.provider ?? ""),
    [ref, setRef] = useState(planned?.reference ?? ""),
    [writing, setWriting] = useState(false),
    [error, setError] = useState("");
  if (!planned) return null;
  const ticket: PlanBooking = {
    ...planned,
    placeholder: false,
    day: leaves,
    arrivalDay: arrives,
    overnight: arrives > leaves,
    time: time || null,
    arrivalTime: arrivalTime || null,
    timezone: from.place.zone,
    arrivalTimezone: to.place.zone,
    reference: ref.trim() || null,
    provider: provider.trim(),
    estimate: null,
  };
  const step = assignBooking(ctx.state, ctx.plan.schedule, ticket, {
    kind: "stage",
    stageId: stage.id,
  });
  const duplicate = ctx.state.bookings.some(
    (b) =>
      !b.placeholder &&
      b.kind === "ferry" &&
      b.day === leaves &&
      b.originPlace === from.title &&
      b.place === to.title &&
      b.reference &&
      b.reference.toLowerCase() === ref.trim().toLowerCase()
  );
  const invalid =
    arrives < leaves ||
    (arrives === leaves &&
      from.place.zone === to.place.zone &&
      time &&
      arrivalTime &&
      arrivalTime <= time);
  const warning = duplicate
    ? t("camper.duplicate")
    : invalid
      ? t("camper.badTimes")
      : step.conflict
        ? step.ferryReason
          ? t("ferryReview." + step.ferryReason, { place: step.conflict })
          : t("camper.problem.fixed")
        : "";
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!clocksValid(event.currentTarget)) return;
    if (warning || writing || ctx.busy || !time || !arrivalTime || !provider.trim()) return;
    setWriting(true);
    try {
      if (await writeAll(ctx, step.ops, t("camper.booked"))) onClose();
      else setError(t("camper.failed"));
    } finally {
      setWriting(false);
    }
  }
  return (
    <Dialog open busy={writing} title={t("camper.enter")} onClose={onClose} maxWidth={610}>
      <form className="flex flex-col gap-3" onSubmit={(e) => void submit(e)}>
        <strong>
          {from.title} → {to.title}
        </strong>
        <p className="t-caption">
          {t("camper.previous", {
            day: planDay(day),
            time: stage.departTime ?? "",
            night: t(stage.overnight ? "camper.night" : "camper.daytime"),
          })}
        </p>
        <div className="grid grid-cols-2 gap-3">
          {([false, true] as const).map((end) => (
            <div key={String(end)} className="flex min-w-0 flex-col gap-2">
              <Field
                label={t(end ? "camper.arrive" : "camper.departure")}
                htmlFor={uid + "day" + end}
              >
                <Select
                  id={uid + "day" + end}
                  value={end ? arrives : leaves}
                  onChange={(e) => (end ? setArrives : setLeaves)(e.target.value)}
                >
                  {ctx.days.map((d) => (
                    <option key={d} value={d}>
                      {planDay(d)}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label={end ? to.title : from.title} htmlFor={uid + "clock" + end}>
                <DateField
                  kind="time"
                  required
                  id={uid + "clock" + end}
                  value={end ? arrivalTime : time}
                  onChange={(e) => (end ? setArrivalTime : setTime)(e.target.value)}
                />
              </Field>
            </div>
          ))}
        </div>
        <Field label={t("camper.operator")} htmlFor={uid + "operator"}>
          <Input
            id={uid + "operator"}
            value={provider}
            onChange={(e) => setProvider(e.target.value)}
            maxLength={200}
            required
          />
        </Field>
        <Field label={t("camper.reference")} htmlFor={uid + "ref"}>
          <Input
            id={uid + "ref"}
            value={ref}
            onChange={(e) => setRef(e.target.value)}
            maxLength={100}
          />
        </Field>
        <p className="t-body">{t("camper.replaceHint", { day: planDay(arrives) })}</p>
        {(warning || error) && <PlanNotice tone="bad">{warning || error}</PlanNotice>}
        <PlanActions>
          <Button
            type="submit"
            variant="primary"
            disabled={!!warning || writing || ctx.busy || !time || !arrivalTime || !provider.trim()}
          >
            {t("camper.replace")}
          </Button>
          <Button onClick={onClose} disabled={writing}>
            {t("cancel")}
          </Button>
        </PlanActions>
      </form>
    </Dialog>
  );
}
