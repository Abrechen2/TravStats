import { useEffect, useState, type JSX } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { logger } from "../../lib/logger";
import { mailIntakeApi } from "../../lib/api/mailIntake";

interface Props {
  value: string;
  /** The id the server holds now; a suggestion equal to it is not offered again. */
  stored: string | null;
  /** Whether a mailbox is saved — only then can mails have been fetched to suggest from. */
  hasSource: boolean;
  disabled: boolean;
  onChange: (value: string) => void;
  /** The user confirmed the suggestion: take it over and save. */
  onAdopt: (value: string) => void;
}

/**
 * The own mailbox's authserv-id. Auto-attach trusts only the topmost Authentication-Results
 * header carrying it. The server suggests a value from the fetched mails; it is never set
 * without the user's click, because one forged first header could otherwise plant it.
 */
export function MailAuthservField({
  value,
  stored,
  hasSource,
  disabled,
  onChange,
  onAdopt,
}: Props): JSX.Element {
  const { t } = useTranslation();
  const [suggestion, setSuggestion] = useState<{ authservId: string; mailCount: number } | null>(
    null
  );

  useEffect(() => {
    if (!hasSource) return;
    let live = true;
    const read = async (): Promise<void> => {
      try {
        const next = await mailIntakeApi.authservSuggestion();
        if (live) setSuggestion(next);
      } catch (err: unknown) {
        // An older server has no such route; the field works without a suggestion.
        logger.warn("Failed to load the authserv-id suggestion", err);
      }
    };
    void read();
    return () => {
      live = false;
    };
  }, [hasSource, stored]);

  const offer = suggestion && suggestion.authservId !== stored ? suggestion : null;
  return (
    <div className="flex flex-col gap-1">
      <label>
        <span className="label">{t("mailIntake:folder.authservId")}</span>
        <input
          className="input"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
      </label>
      <p className="t-caption">{t("mailIntake:folder.authservHelp")}</p>
      {offer && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="btn-secondary"
            disabled={disabled}
            onClick={() => onAdopt(offer.authservId)}
          >
            {t("mailIntake:folder.authservSuggest", { id: offer.authservId })}
          </button>
          <span className="t-caption">
            {t("mailIntake:folder.authservSuggestHint", { count: offer.mailCount })}
          </span>
        </div>
      )}
    </div>
  );
}
