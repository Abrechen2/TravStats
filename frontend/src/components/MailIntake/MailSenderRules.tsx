import { useCallback, useEffect, useState, type JSX } from "react";

import { useTranslation } from "../../hooks/useTranslation";
import { logger } from "../../lib/logger";
import { mailIntakeApi, mailIntakeErrorCode, type MailRule } from "../../lib/api/mailIntake";
import InlineError from "../ui/InlineError";

/**
 * The account's allow/deny rules for the mail intake. "Erlauben" lets a sender's mail be
 * inspected — it never makes an advert a booking; "Sperren" keeps it out, visibly. Rules learned
 * from a "Werbung" dismissal show here too and can be removed like any other. Saved at once,
 * not with the folder's "Speichern".
 */
export default function MailSenderRules({ disabled }: { disabled: boolean }): JSX.Element {
  const { t } = useTranslation(["mailIntake"]);
  const [rules, setRules] = useState<MailRule[] | null>(null);
  const [value, setValue] = useState("");
  const [effect, setEffect] = useState<"allow" | "deny">("deny");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    try {
      setRules(await mailIntakeApi.rules());
    } catch (err) {
      logger.error("Failed to load the mail sender rules", err);
      console.warn("[mail rules] load failed", err);
      setError(t("mailIntake:rules.loadError"));
    }
  }, [t]);
  useEffect(() => {
    void load();
  }, [load]);

  const act = async (work: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await load();
    } catch (err) {
      logger.error("Mail sender rule action failed", err);
      console.warn("[mail rules] action failed", err);
      setError(
        mailIntakeErrorCode(err) === "MAIL_RULE_INVALID"
          ? t("mailIntake:rules.invalid")
          : t("mailIntake:rules.actionError")
      );
    } finally {
      setBusy(false);
    }
  };

  const add = (): Promise<void> =>
    act(async () => {
      await mailIntakeApi.addRule(effect, value.trim());
      setValue("");
    });

  const row = (rule: MailRule): JSX.Element => (
    <li
      key={rule.id}
      data-testid="mail-rule"
      className="flex flex-wrap items-center justify-between gap-2"
    >
      <span className="flex flex-col">
        <span>
          <span
            className="t-label-mono"
            style={{ color: rule.effect === "deny" ? "var(--ts-bad)" : "var(--ts-good)" }}
          >
            {t(`mailIntake:rules.effect.${rule.effect}`)}
          </span>{" "}
          {rule.value}
        </span>
        {(rule.subjectStem || rule.origin === "learned") && (
          <span className="t-caption">
            {rule.subjectStem ? t("mailIntake:rules.subjectOnly", { stem: rule.subjectStem }) : ""}
            {rule.subjectStem && rule.origin === "learned" ? " · " : ""}
            {rule.origin === "learned" ? t("mailIntake:rules.learned") : ""}
          </span>
        )}
      </span>
      <button
        type="button"
        className="btn-secondary"
        disabled={disabled || busy}
        onClick={() => void act(() => mailIntakeApi.removeRule(rule.id))}
      >
        {t("mailIntake:rules.remove")}
      </button>
    </li>
  );

  return (
    <section
      aria-labelledby="mail-rules-title"
      className="flex flex-col gap-3"
      data-testid="mail-rules"
    >
      <h5 id="mail-rules-title" className="t-label-mono">
        {t("mailIntake:rules.title")}
      </h5>
      <p className="t-caption">{t("mailIntake:rules.help")}</p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex-1" style={{ minWidth: 220 }}>
          <span className="label">{t("mailIntake:rules.value")}</span>
          <input
            className="input"
            value={value}
            placeholder={t("mailIntake:rules.placeholder")}
            disabled={disabled || busy}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && value.trim()) {
                e.preventDefault();
                void add();
              }
            }}
          />
        </label>
        <label>
          <span className="label">{t("mailIntake:rules.effectLabel")}</span>
          <select
            className="input"
            value={effect}
            disabled={disabled || busy}
            onChange={(e) => setEffect(e.target.value as "allow" | "deny")}
          >
            <option value="deny">{t("mailIntake:rules.effect.deny")}</option>
            <option value="allow">{t("mailIntake:rules.effect.allow")}</option>
          </select>
        </label>
        <button
          type="button"
          className="btn-secondary"
          disabled={disabled || busy || value.trim().length < 3}
          onClick={() => void add()}
        >
          {t("mailIntake:rules.add")}
        </button>
      </div>
      {error && <InlineError>{error}</InlineError>}
      {rules && rules.length === 0 && <p className="t-caption">{t("mailIntake:rules.none")}</p>}
      {rules && rules.length > 0 && <ul className="flex flex-col gap-2">{rules.map(row)}</ul>}
    </section>
  );
}
