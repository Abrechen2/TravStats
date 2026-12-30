import { useEffect, useId, useRef, useState } from "react";
import { Button, Dialog, Field, Input, Select, TextArea } from "../../../components/ui";
import { Icon } from "../../../components/ui/Icon";
import { useEnabledDomains } from "../../../hooks/useEnabledDomains";
import { useTranslation } from "../../../hooks/useTranslation";
import type { PlanBooking } from "../../../lib/api/travplan";
import { ownsPlan, type PlanCtx } from "../planContext";
import { planDay } from "../format";
import { PlanActions, PlanNotice } from "../planLayout";
import { PlanCheck } from "../PlanParts";
import { stationDays } from "../route/routeModel";
import { assignBooking, keepBooking, updateBooking, type Step } from "./assignBooking";
import { canCreateNight, createNight } from "./createFromBooking";
import { namedPlace } from "../route/nearbyPlaces";
import { matchBooking, targetsFor, type DropTarget } from "./matchBooking";
import { FerryReview } from "./FerryReview";
import { MAX_PASTE_CHARS, readBooking } from "./readBooking";

const key = (t: DropTarget) => (t.kind === "night" ? "n:" + t.stationId : "s:" + t.stageId);

/** "Übernachtung in Palermo (Mi., 3. Juni)" / "Genua → Palermo (Di., 2. Juni)". */
export function useTargetLabel(ctx: PlanCtx) {
  const { t } = useTranslation("travplan"),
    { state, plan } = ctx;
  return (target: DropTarget) => {
    if (target.kind === "night") {
      const s = state.stations.find((x) => x.id === target.stationId);
      const day = stationDays(plan.schedule, target.stationId).arrive;
      return t("drop.nightAt", { place: s?.title ?? "?", day: planDay(day) ?? "" });
    }
    const g = state.stages.find((x) => x.id === target.stageId),
      from = state.stations.find((s) => s.id === g?.fromStationId),
      to = state.stations.find((s) => s.id === g?.toStationId),
      day = g?.departDay ?? plan.schedule?.stages.find((s) => s.stageId === g?.id)?.departDay;
    return t("drop.journey", { from: from?.title, to: to?.title, day: planDay(day ?? null) ?? "" });
  };
}

/**
 * "Buchung ablegen" (spec 2026-11-28 §4.5): a mail, PDF or pasted text is read by the TravStats
 * parsers, and each booking in it goes to its night or journey: on its own when the match is
 * clear, after one question when not. Every step is one undo.
 */
export function BookingDropDialog({
  ctx,
  hint,
  initialFile,
  onClose,
}: {
  ctx: PlanCtx;
  hint: DropTarget | null;
  initialFile: File | null;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation("travplan"),
    language = i18n?.language?.startsWith("en") ? "en" : "de",
    uid = useId(),
    label = useTargetLabel(ctx),
    { isEnabled } = useEnabledDomains(),
    { state, plan } = ctx,
    hintStage = hint?.kind === "stage" ? state.stages.find((g) => g.id === hint.stageId) : null;
  const [file, setFile] = useState<File | null>(initialFile),
    [text, setText] = useState(""),
    [useAI, setUseAI] = useState(false),
    // A drop on a ferry crossing reads the ticket as one: detection never answers "ferry".
    [ferry, setFerry] = useState(hintStage?.mode === "ferry"),
    [reading, setReading] = useState(false),
    [writing, setWriting] = useState(false),
    [error, setError] = useState(""),
    [queue, setQueue] = useState<PlanBooking[] | null>(null),
    [other, setOther] = useState(""),
    tried = useRef(new Set<string>());
  const current = queue?.[0] ?? null,
    verdict = current ? matchBooking(state, plan.schedule, current, hint) : null;

  async function read(source: File | null) {
    setReading(true);
    setError("");
    try {
      const out = await readBooking({
        file: source,
        text,
        domain: ferry && isEnabled("ferry") ? "ferry" : "auto",
        useAI,
        retain: !!source && ownsPlan(plan),
        plan,
      });
      if (!out.drafts.length)
        setError(
          out.note
            ? t("ferryNone." + out.note, { defaultValue: t("ferryNone.nothing") })
            : t("drop.nothing")
        );
      setQueue(out.drafts.length ? out.drafts : null);
    } catch (cause) {
      ctx.onError(cause);
      setError(t("drop.failed"));
    } finally {
      setReading(false);
    }
  }
  async function apply(step: Step, toast: string) {
    if (step.conflict) {
      setError(
        t(step.ferryReason ? "ferryReview." + step.ferryReason : "drop.conflict", {
          place: step.conflict,
        })
      );
      return;
    }
    if (!ctx.runStep) return;
    setWriting(true);
    const ok = await ctx.runStep(step, toast);
    setWriting(false);
    if (ok) {
      setOther("");
      setError("");
      setQueue((q) => q?.slice(1) ?? null);
    }
  }
  // "Neu anlegen": the stay becomes its own night at the place it names.
  async function create(b: PlanBooking) {
    const name = b.place || b.title;
    setWriting(true);
    setError("");
    let place;
    try {
      place = await namedPlace(name, language);
    } catch (cause) {
      ctx.onError(cause);
      setError(t("drop.placeFailed"));
      setWriting(false);
      return;
    }
    setWriting(false);
    if (!place) {
      setError(t("drop.noPlace", { place: name }));
      return;
    }
    const lastDay = ctx.days[ctx.days.length - 1] ?? state.endDay ?? b.endDay ?? b.day!;
    const made = createNight(state, plan.schedule, b, place, lastDay);
    if ("refused" in made) {
      setError(
        made.refused === "pastEnd"
          ? t("drop.pastEnd", { day: planDay(made.lastDay) })
          : t("drop.conflict", { place: made.place })
      );
      return;
    }
    void apply(made, t("drop.created", { place: place.name }));
  }
  const take = (b: PlanBooking, target: DropTarget) => {
    const step = assignBooking(state, plan.schedule, b, target);
    void apply(step, t("drop.assigned", { title: b.title, target: label(target) }));
  };

  // A file handed over by a drop on a day is read at once.
  useEffect(() => {
    if (initialFile) void read(initialFile);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- read once, with the file the dialog opened on
  }, []);
  // A clear match is assigned without asking; the toast names it and can take it back.
  useEffect(() => {
    if (!current || verdict?.kind !== "sure" || writing || tried.current.has(current.id)) return;
    tried.current.add(current.id);
    take(current, verdict.match.target);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs per booking in the queue
  }, [current?.id, verdict?.kind, writing]);

  const others = current ? targetsFor(state, current) : [];
  const chosen = others.find((o) => key(o) === other);
  const target = chosen ?? (!other && verdict?.kind === "ask" ? verdict.best.target : undefined);
  const stageId =
    verdict?.kind === "duplicate"
      ? state.stages.find((g) => g.bookingId === verdict.bookingId)?.id
      : target?.kind === "stage"
        ? target.stageId
        : undefined;
  const preview =
    current?.kind === "ferry"
      ? verdict?.kind === "duplicate"
        ? updateBooking(state, plan.schedule, verdict.bookingId, current)
        : target
          ? assignBooking(state, plan.schedule, current, target)
          : null
      : null;
  const busy = reading || writing || ctx.busy;
  return (
    <Dialog open onClose={onClose} busy={busy} title={t("drop.title")} maxWidth={640}>
      <div className="flex flex-col" style={{ gap: "var(--ts-space-lg)" }}>
        {!ownsPlan(plan) && <p className="t-caption">{t("members.fileNote")}</p>}
        {queue === null ? (
          <>
            <div
              data-testid="drop-zone"
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const dropped = e.dataTransfer.files?.[0];
                if (dropped) {
                  setFile(dropped);
                  void read(dropped);
                }
              }}
              className="flex flex-col items-center"
              style={{
                gap: "var(--ts-space-sm)",
                padding: "var(--ts-space-xl)",
                border: "medium dashed var(--ts-border)",
                borderRadius: "var(--ts-radius-card)",
              }}
            >
              <Icon name="upload" size={24} />
              <span className="t-body">{t("drop.zone")}</span>
              <Input
                id={uid + "-file"}
                type="file"
                aria-label={t("drop.file")}
                accept=".pdf,.eml,.msg,.txt"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </div>
            <Field label={t("drop.paste")} htmlFor={uid + "-paste"}>
              <TextArea
                id={uid + "-paste"}
                rows={4}
                value={text}
                maxLength={MAX_PASTE_CHARS}
                onChange={(e) => setText(e.target.value)}
              />
            </Field>
            {isEnabled("ferry") && (
              <PlanCheck checked={ferry} onChange={setFerry}>
                {t("drop.ferry")}
              </PlanCheck>
            )}
            <PlanCheck checked={useAI} onChange={setUseAI}>
              {t("parseAI")}
            </PlanCheck>
            <p className="t-caption">
              {state.ai.policy === "cloud_allowed" ? t("parseCloud") : t("parseLocal")}
            </p>
            {error && <PlanNotice tone="bad">{error}</PlanNotice>}
            <PlanActions>
              <Button
                variant="primary"
                disabled={busy || (!file && !text.trim())}
                onClick={() => void read(file)}
              >
                {reading ? t("drop.reading") : t("drop.read")}
              </Button>
            </PlanActions>
          </>
        ) : !current ? (
          <>
            {error ? (
              <PlanNotice tone="bad">{error}</PlanNotice>
            ) : (
              <p className="t-body">{t("drop.done")}</p>
            )}
            <PlanActions>
              <Button onClick={onClose}>{t("drop.close")}</Button>
            </PlanActions>
          </>
        ) : (
          <>
            <div>
              <h3 className="t-card-title">{current.title}</h3>
              <p className="t-caption">
                {[planDay(current.day), current.reference].filter(Boolean).join(" · ")}
              </p>
            </div>
            {error && <PlanNotice tone="bad">{error}</PlanNotice>}
            {current.kind === "ferry" && (
              <FerryReview ctx={ctx} booking={current} stageId={stageId} />
            )}
            {preview?.conflict && (
              <PlanNotice tone="bad">
                {t(
                  preview.ferryReason
                    ? "ferryReview." + preview.ferryReason
                    : "ferryReview.protected",
                  { place: preview.conflict }
                )}
              </PlanNotice>
            )}
            {verdict?.kind === "sure" && <p className="t-body">{t("drop.assigning")}</p>}
            {verdict?.kind === "ask" && !other && !preview?.conflict && (
              <p className="t-body">{t("drop.ask", { target: label(verdict.best.target) })}</p>
            )}
            {verdict?.kind === "none" && !chosen && (
              <p className="t-body">
                {t(
                  current.kind === "ferry" && !others.length ? "ferryReview.noStage" : "drop.none"
                )}
              </p>
            )}
            {verdict?.kind === "duplicate" && <p className="t-body">{t("drop.duplicate")}</p>}
            {verdict?.kind !== "duplicate" && others.length > 0 && (
              <Field label={t("drop.other")} htmlFor={uid + "-other"}>
                <Select
                  id={uid + "-other"}
                  value={other}
                  onChange={(e) => {
                    setError("");
                    setOther(e.target.value);
                  }}
                >
                  <option value="">{t("drop.pick")}</option>
                  {others.map((o) => (
                    <option key={key(o)} value={key(o)}>
                      {label(o)}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <PlanActions>
              {verdict?.kind === "ask" && !other && (
                <Button
                  variant="primary"
                  disabled={busy || !!preview?.conflict}
                  onClick={() => take(current, verdict.best.target)}
                >
                  {t(current.kind === "ferry" ? "ferryReview.confirm" : "drop.yes")}
                </Button>
              )}
              {chosen && (
                <Button
                  variant="primary"
                  disabled={busy || !!preview?.conflict}
                  onClick={() => take(current, chosen)}
                >
                  {t(current.kind === "ferry" ? "ferryReview.confirm" : "drop.assign")}
                </Button>
              )}
              {(verdict?.kind === "none" || verdict?.kind === "ask") &&
                !other &&
                canCreateNight(current) && (
                  <Button
                    variant={verdict.kind === "none" ? "primary" : "secondary"}
                    disabled={busy}
                    onClick={() => void create(current)}
                  >
                    {t("drop.create")}
                  </Button>
                )}
              {verdict?.kind === "duplicate" && (
                <Button
                  variant="primary"
                  disabled={busy || !!preview?.conflict}
                  onClick={() =>
                    void apply(
                      updateBooking(state, plan.schedule, verdict.bookingId, current),
                      t("drop.updated", { title: current.title })
                    )
                  }
                >
                  {t("drop.update")}
                </Button>
              )}
              {verdict?.kind !== "duplicate" && (
                <Button
                  disabled={busy}
                  onClick={() =>
                    void apply(keepBooking(current), t("drop.kept", { title: current.title }))
                  }
                >
                  {t("drop.keep")}
                </Button>
              )}
              <Button
                disabled={busy}
                onClick={() => {
                  setError("");
                  setOther("");
                  setQueue((q) => q?.slice(1) ?? null);
                }}
              >
                {t("drop.skip")}
              </Button>
            </PlanActions>
          </>
        )}
      </div>
    </Dialog>
  );
}
