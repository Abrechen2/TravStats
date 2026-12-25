import { clocksValid } from "./clockInput";
import { useId, useState, type FormEvent } from "react";
import { Button, Dialog, Field, Input, Select, TextArea } from "../../../components/ui";
import DateField from "../../../components/ui/DateField";
import { useTranslation } from "../../../hooks/useTranslation";
import type { PlanPlace } from "../../../lib/api/travplan";
import { addDays } from "../../../shared/time";
import { planDay } from "../format";
import { PlanActions, PlanNotice } from "../planLayout";
import { writeAll, type PlanCtx } from "../planContext";
import { PlanCheck } from "../PlanParts";
import { PlacePicker } from "../route/PlacePicker";
import { camperJourney, excursionBase } from "./camperRoute";

function PortOrStop({
  label,
  port,
  place,
  pick,
}: {
  label: string;
  port: boolean;
  place: PlanPlace | null;
  pick: (p: PlanPlace | null) => void;
}) {
  const { t } = useTranslation("travplan");
  const [wide, setWide] = useState(false);
  if (!place)
    return (
      <div className="flex flex-col items-start gap-1">
        <div className="w-full">
          <PlacePicker kind={port && !wide ? "port" : "any"} label={label} onPick={pick} />
        </div>
        {port && (
          <Button onClick={() => setWide(!wide)} aria-pressed={wide}>
            {t(wide ? "camper.portsOnly" : "camper.searchAll")}
          </Button>
        )}
      </div>
    );
  return (
    <div className="flex items-center justify-between gap-2">
      <div>
        <p className="t-caption">{label}</p>
        <strong>{place.name}</strong>
      </div>
      <Button onClick={() => pick(null)} aria-label={t("camper.changePlace", { name: place.name })}>
        {t("camper.change")}
      </Button>
    </div>
  );
}

export function JourneyDialog({
  ctx,
  initialDay,
  onClose,
}: {
  ctx: PlanCtx;
  initialDay: string;
  onClose: () => void;
}) {
  const { t } = useTranslation("travplan"),
    id = useId(),
    [day, setDay] = useState(initialDay),
    [ferry, setFerry] = useState(false),
    [from, setFrom] = useState<PlanPlace | null>(null),
    [to, setTo] = useState<PlanPlace | null>(null),
    [stop, setStop] = useState<PlanPlace | null>(null),
    [time, setTime] = useState(""),
    [duration, setDuration] = useState(""),
    [overnight, setOvernight] = useState(true),
    [activity, setActivity] = useState(""),
    [note, setNote] = useState(""),
    [writing, setWriting] = useState(false),
    [failed, setFailed] = useState(false);
  const base = excursionBase(ctx.state, ctx.plan.schedule, day);
  const fields = { day, time: time || null, minutes: duration ? Number(duration) : null, note };
  const draft = ferry
    ? from && to && { ...fields, kind: "ferry" as const, from, to, overnight }
    : stop && { ...fields, kind: "stop" as const, place: stop, activity };
  const select = (bySea: boolean) => {
    if (ferry === bySea) return;
    setFerry(bySea);
    setTime("");
    setDuration("");
    setNote("");
    setFailed(false);
  };
  // No IDs are persisted until the user accepts. Every write is within a single server batch.
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!clocksValid(event.currentTarget)) return;
    if (!draft || writing || ctx.busy) return;
    const result = camperJourney(ctx.state, ctx.plan.schedule, draft);
    if (!result.ops) {
      setProblem(result.error);
      return;
    }
    setWriting(true);
    try {
      if (await writeAll(ctx, result.ops, t(ferry ? "camper.planned" : "camper.stopAdded")))
        onClose();
      else setFailed(true);
    } finally {
      setWriting(false);
    }
  }
  const [problem, setProblem] = useState("");
  return (
    <Dialog open busy={writing} onClose={onClose} title={t("camper.add")} maxWidth={600}>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => void submit(e)}
        onChange={() => setProblem("")}
      >
        <div className="grid grid-cols-2 gap-2">
          <Button
            variant={!ferry ? "primary" : "secondary"}
            aria-pressed={!ferry}
            onClick={() => {
              select(false);
              setProblem("");
            }}
          >
            {t("camper.stop")}
          </Button>
          <Button
            variant={ferry ? "primary" : "secondary"}
            aria-pressed={ferry}
            onClick={() => {
              select(true);
              setProblem("");
            }}
          >
            {t("camper.ferry")}
          </Button>
        </div>
        <Field label={t("camper.day")} htmlFor={id + "day"}>
          <Select id={id + "day"} value={day} onChange={(e) => setDay(e.target.value)}>
            {ctx.days.map((d, i) => (
              <option value={d} key={d}>
                {t("days.number", { n: i + 1 })} · {planDay(d)}
              </option>
            ))}
          </Select>
        </Field>
        {ferry ? (
          <>
            <PortOrStop
              port
              label={t("camper.from")}
              place={from}
              pick={(p) => {
                setFrom(p);
                setProblem("");
              }}
            />
            <PortOrStop
              port
              label={t("camper.to")}
              place={to}
              pick={(p) => {
                setTo(p);
                setProblem("");
              }}
            />
            <PlanCheck
              checked={overnight}
              onChange={(value) => {
                setOvernight(value);
                setProblem("");
              }}
            >
              {t("camper.overnight")}
            </PlanCheck>
            <p className="t-caption">
              {t("camper.crossingHint", { day: planDay(overnight ? addDays(day, 1) : day) })}
            </p>
          </>
        ) : (
          <>
            {base && <p className="t-caption">{t("camper.excursion", { place: base.title })}</p>}
            <PortOrStop
              port={false}
              label={t("camper.place")}
              place={stop}
              pick={(p) => {
                setStop(p);
                setProblem("");
              }}
            />
            <Field label={t("camper.activity")} htmlFor={id + "activity"}>
              <Input
                id={id + "activity"}
                maxLength={200}
                value={activity}
                onChange={(e) => setActivity(e.target.value)}
              />
            </Field>
          </>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label={t(ferry ? "camper.depart" : "camper.start")} htmlFor={id + "time"}>
            <DateField
              kind="time"
              id={id + "time"}
              value={time}
              onChange={(e) => setTime(e.target.value)}
            />
          </Field>
          <Field
            label={t(ferry && !overnight ? "camper.requiredMinutes" : "camper.minutes")}
            htmlFor={id + "duration"}
          >
            <Input
              id={id + "duration"}
              type="number"
              min={1}
              max={1440}
              required={ferry && !overnight}
              value={duration}
              onChange={(e) => setDuration(e.target.value)}
            />
          </Field>
        </div>
        <Field label={t("fields.note")} htmlFor={id + "note"}>
          <TextArea
            rows={2}
            maxLength={1000}
            id={id + "note"}
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
        </Field>
        {problem && <PlanNotice tone="bad">{t("camper.problem." + problem)}</PlanNotice>}
        {failed && <PlanNotice tone="bad">{t("camper.failed")}</PlanNotice>}
        <PlanActions>
          <Button type="submit" variant="primary" disabled={!draft || writing || ctx.busy}>
            {t(ferry ? "camper.reserve" : "camper.addStop")}
          </Button>
          <Button disabled={writing} onClick={onClose}>
            {t("cancel")}
          </Button>
        </PlanActions>
      </form>
    </Dialog>
  );
}
