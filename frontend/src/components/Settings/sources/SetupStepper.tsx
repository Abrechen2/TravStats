import { useMemo, useState, type JSX } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "../../../hooks/useTranslation";
import { logger } from "../../../lib/logger";
import { saveSwitch } from "../../../store/confirmedSettings";
import Button from "../../ui/Button";
import Chip from "../../ui/Chip";
import Dialog from "../../ui/Dialog";
import InlineError from "../../ui/InlineError";
import { planSetup, SETUP_CHOICES, type SetupChoice, type SetupSwitch } from "./setupPlan";
import type { SourcesFacts } from "./sourcesModel";

type Phase = "choose" | "review" | "done";

async function apply(change: SetupSwitch): Promise<void> {
  if (change.key === "tripPurposes") await saveSwitch("tripPurposes", change.value);
  else await saveSwitch(change.key, change.value);
}

/**
 * "Was nutzt du?": pick what you use, see what will be switched on and what is
 * still missing, apply. Only the account's own switches are written here; every
 * source is connected on its own page, behind its own consent (`setupPlan.ts`).
 */
export default function SetupStepper({
  open,
  facts,
  onClose,
  onApplied,
}: {
  open: boolean;
  facts: SourcesFacts;
  onClose: () => void;
  onApplied: () => void;
}): JSX.Element {
  const { t } = useTranslation(["sources", "common"]);
  const [phase, setPhase] = useState<Phase>("choose");
  const [chosen, setChosen] = useState<ReadonlySet<SetupChoice>>(new Set());
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const plan = useMemo(() => planSetup(chosen, facts), [chosen, facts]);

  const toggle = (choice: SetupChoice): void => {
    const next = new Set(chosen);
    if (next.has(choice)) next.delete(choice);
    else next.add(choice);
    setChosen(next);
  };

  const close = (): void => {
    setPhase("choose");
    setChosen(new Set());
    setFailed(false);
    onClose();
  };

  const confirm = async (): Promise<void> => {
    setBusy(true);
    setFailed(false);
    try {
      for (const change of plan.switches) await apply(change);
      setPhase("done");
      onApplied();
    } catch (error: unknown) {
      logger.warn("Guided setup: a switch was not saved", error);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const steps = (
    <ul className="flex flex-col" style={{ gap: "var(--ts-space-xs)", margin: 0, padding: 0 }}>
      {plan.steps.map((s) => (
        <li key={s.id} className="t-body" style={{ listStyle: "none" }} data-testid="setup-step">
          {s.fix ? (
            <Link
              to={s.fix}
              onClick={close}
              className="underline"
              style={{ color: "var(--ts-accent)" }}
            >
              {t(s.line.key)}
            </Link>
          ) : (
            t(s.line.key)
          )}
        </li>
      ))}
    </ul>
  );

  const footer =
    phase === "choose" ? (
      <Button variant="primary" disabled={chosen.size === 0} onClick={() => setPhase("review")}>
        {t("sources:setup.next")}
      </Button>
    ) : phase === "review" ? (
      <>
        <Button onClick={() => setPhase("choose")} disabled={busy}>
          {t("sources:setup.back")}
        </Button>
        <Button variant="primary" onClick={() => void confirm()} disabled={busy}>
          {t("sources:setup.apply")}
        </Button>
      </>
    ) : (
      <Button variant="primary" onClick={close}>
        {t("sources:setup.close")}
      </Button>
    );

  return (
    <Dialog
      open={open}
      onClose={close}
      title={t("sources:setup.title")}
      footer={footer}
      busy={busy}
      testId="sources-setup"
    >
      {phase === "choose" && (
        <div className="flex flex-col" style={{ gap: "var(--ts-space-md)" }}>
          <p className="t-body" style={{ margin: 0 }}>
            {t("sources:setup.question")}
          </p>
          <div className="flex flex-wrap" style={{ gap: "var(--ts-space-sm)" }}>
            {SETUP_CHOICES.map((c) => (
              <Chip key={c} active={chosen.has(c)} onClick={() => toggle(c)}>
                {t(`sources:setup.choice.${c}`)}
              </Chip>
            ))}
          </div>
        </div>
      )}
      {phase === "review" && (
        <div className="flex flex-col" style={{ gap: "var(--ts-space-md)" }}>
          <p className="t-body" style={{ margin: 0, fontWeight: 700 }}>
            {t("sources:setup.switchesTitle")}
          </p>
          {plan.switches.length === 0 ? (
            <p className="t-caption" style={{ margin: 0 }}>
              {t("sources:setup.noSwitches")}
            </p>
          ) : (
            <ul style={{ margin: 0, padding: 0 }}>
              {plan.switches.map((s) => (
                <li
                  key={s.key}
                  className="t-body"
                  style={{ listStyle: "none" }}
                  data-testid="setup-switch"
                >
                  {t(`sources:setup.switch.${s.key}`)}
                </li>
              ))}
            </ul>
          )}
          <p className="t-caption" style={{ margin: 0 }}>
            {t("sources:setup.consentNote")}
          </p>
          {plan.steps.length > 0 && (
            <>
              <p className="t-body" style={{ margin: 0, fontWeight: 700 }}>
                {t("sources:setup.stepsTitle")}
              </p>
              {steps}
            </>
          )}
          {failed && <InlineError>{t("sources:setup.failed")}</InlineError>}
        </div>
      )}
      {phase === "done" && (
        <div className="flex flex-col" style={{ gap: "var(--ts-space-md)" }}>
          <p className="t-body" style={{ margin: 0 }} role="status">
            {t("sources:setup.done")}
          </p>
          {plan.steps.length > 0 && steps}
        </div>
      )}
    </Dialog>
  );
}
