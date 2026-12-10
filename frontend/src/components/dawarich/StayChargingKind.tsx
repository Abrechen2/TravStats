import type { JSX } from "react";
import { useTranslation } from "../../hooks/useTranslation";

/**
 * "Laden": the owner's word that this stop was a charge. Confirming it teaches the inbox that the
 * place is a charger (learned from his own confirmations only, nothing leaves the server); the
 * learner presets it for a short stop at a place he confirmed before.
 */
export default function StayChargingKind({
  learnedCount,
  checked,
  disabled,
  onChange,
}: {
  /** Confirmed charging visits at the suggested place; null: nothing learned for this stop. */
  learnedCount: number | null;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}): JSX.Element {
  const { t } = useTranslation(["suggestionSources"]);
  return (
    <div data-testid="stay-charging">
      {learnedCount !== null && (
        <p className="t-caption">
          {t("suggestionSources:inbox.charging.likely")} ·{" "}
          {t("suggestionSources:inbox.charging.because", { count: learnedCount })}
        </p>
      )}
      <label className="inline-flex items-center gap-2">
        <input
          type="checkbox"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        {t("suggestionSources:inbox.charging.confirm")}
      </label>
    </div>
  );
}
