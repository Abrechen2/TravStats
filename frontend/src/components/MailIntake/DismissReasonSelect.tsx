import type { JSX } from "react";

import { useTranslation } from "../../hooks/useTranslation";
import type { MailDismissReason } from "../../lib/api/mailIntake";

const REASONS: MailDismissReason[] = ["marketing", "already", "not_mine"];

/**
 * "Ausblenden" / "Ignorieren" with a reason: one pick discards the mail. "Werbung" teaches a
 * narrow, reversible rule; "Schon drin" and "Nicht meins" teach nothing about the sender.
 */
export default function DismissReasonSelect({
  label,
  disabled,
  onPick,
}: {
  label: string;
  disabled: boolean;
  onPick: (reason: MailDismissReason) => void;
}): JSX.Element {
  const { t } = useTranslation(["mailIntake"]);
  return (
    <select
      className="input"
      aria-label={label}
      value=""
      disabled={disabled}
      style={{ width: "auto" }}
      onChange={(e) => {
        const reason = e.target.value as MailDismissReason;
        if (REASONS.includes(reason)) onPick(reason);
      }}
    >
      <option value="" disabled>
        {label}
      </option>
      {REASONS.map((reason) => (
        <option key={reason} value={reason}>
          {t(`mailIntake:dismiss.${reason}`)}
        </option>
      ))}
    </select>
  );
}
