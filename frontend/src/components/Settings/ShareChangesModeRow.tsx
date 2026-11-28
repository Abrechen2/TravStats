import { useEffect, useState } from "react";
import type { JSX, ReactNode } from "react";

import { useTranslation } from "../../hooks/useTranslation";
import { sharingApi } from "../../lib/api/sharing";
import { logger } from "../../lib/logger";
import { reportPageError } from "../../store/pageErrorStore";
import type { ShareChangesMode } from "../../types/sharingPending";
import { ChoiceControl, SettingItem, type LockReason } from "../ui/settings";
import { SettingRows } from "../ui/SettingRow";
import { useRowCopy } from "./rowCopy";
import { SectionCard, SectionTitle } from "./SettingsShared";

/**
 * "Änderungen geteilter Reisen: erst bestätigen (Standard) / sofort übernehmen" (owner,
 * 2026-11-28). A failed load or save is said on the row, never shown as the default.
 */
export function ShareChangesModeRow({
  locked,
}: {
  locked?: { why: LockReason; reason: ReactNode };
}): JSX.Element {
  const { t } = useTranslation(["sharing"]);
  const copy = useRowCopy("sharing")("aenderungen");
  const [mode, setMode] = useState<ShareChangesMode | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const answer = await sharingApi.getChangesMode();
        if (!cancelled) setMode(answer.mode);
      } catch (err) {
        logger.warn("Failed to load the shared-trip changes setting:", err);
        if (!cancelled) setError(t("sharing:settings.changesMode.loadFailed"));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [t]);

  const change = async (next: ShareChangesMode): Promise<void> => {
    const previous = mode;
    setMode(next);
    setError(null);
    try {
      await sharingApi.setChangesMode(next);
    } catch (err) {
      logger.error("Failed to save the shared-trip changes setting:", err);
      setMode(previous);
      const message = t("sharing:settings.changesMode.saveFailed");
      setError(message);
      reportPageError(message);
    }
  };

  return (
    <SettingItem
      title={copy.title}
      sub={copy.sub}
      help={copy.help}
      locked={locked}
      error={error ?? undefined}
    >
      {mode && (
        <ChoiceControl<ShareChangesMode>
          label={copy.title}
          value={mode}
          options={[
            { value: "confirm", label: t("sharing:settings.changesMode.confirm") },
            { value: "auto", label: t("sharing:settings.changesMode.auto") },
          ]}
          onChange={(next) => void change(next)}
        />
      )}
    </SettingItem>
  );
}

/** The row in its own card, below the list of people (Settings -> Freunde & Teilen). */
export function ShareChangesModeCard(): JSX.Element {
  const { t } = useTranslation(["settingsRows"]);
  return (
    <SectionCard>
      <SectionTitle title={t("settingsRows:sharing.sections.accounts")} />
      <SettingRows>
        <ShareChangesModeRow />
      </SettingRows>
    </SectionCard>
  );
}
