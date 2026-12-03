import { useEffect, useState, type JSX } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { tripSuggestionsApi } from "../../lib/api/tripSuggestions";
import type { TripPurposes } from "../../lib/api/types";
import { logger } from "../../lib/logger";
import { saveSwitch } from "../../store/confirmedSettings";
import { useSuggestionSwitchesStore } from "../../store/suggestionSwitchesStore";
import type { TripSuggestionList } from "../../types/tripSuggestion";
import { ErrorLine, SettingItem, SwitchControl, useSettingWrite } from "../ui/settings";
import { useRowCopy } from "./rowCopy";

type Status = Pick<TripSuggestionList, "hidden" | "workSetup">;

/**
 * Trip suggestions by purpose (spec 2026-12-01): business and private, each its
 * own switch inside "Reisen vorschlagen", and whether a business trip needs a
 * calendar event or a plugin visit behind it. The rows say what is hidden and
 * what is missing for business — never a card that just goes away.
 * Only while trip suggestions are on.
 */
export default function TripSuggestionPurposeRows(): JSX.Element | null {
  const { t } = useTranslation(["settingsRows"]);
  const row = useRowCopy("trips");
  const on = useSuggestionSwitchesStore((s) => s.trips);
  const saved = useSuggestionSwitchesStore((s) => s.tripPurposes);
  const write = useSettingWrite<TripPurposes>("trips.suggestions.purposes", saved, (v, o) =>
    saveSwitch("tripPurposes", v, o)
  );
  const [status, setStatus] = useState<Status | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!on) return;
    let live = true;
    const read = async (): Promise<void> => {
      try {
        const list = await tripSuggestionsApi.list();
        if (live) {
          setStatus({ hidden: list.hidden, workSetup: list.workSetup });
          setFailed(false);
        }
      } catch (error: unknown) {
        logger.warn("Failed to read the trip suggestion status", error);
        if (live) setFailed(true);
      }
    };
    void read();
    return () => {
      live = false;
    };
  }, [on, saved]);

  if (!on) return null;
  const value = write.value;
  const set = (next: TripPurposes) => write.choose(next);
  const business = row("dienst");
  const evidence = row("beleg");
  const leisure = row("privat");
  const setup = status?.workSetup;
  const missing = setup && !setup.calendarBusinessRule && !setup.plugin;
  const hidden = status?.hidden;
  const hiddenLine = (n: number | undefined, key: string): string | undefined =>
    n ? t(`settingsRows:trips.${key}`, { count: n }) : undefined;

  return (
    <>
      <SettingItem
        title={business.title}
        sub={
          missing
            ? t("settingsRows:trips.dienst.missing")
            : (hiddenLine(hidden?.business, "dienst.hidden") ?? business.sub)
        }
        save={write}
        control={
          <SwitchControl
            checked={value.business.enabled}
            onChange={(enabled) => set({ ...value, business: { ...value.business, enabled } })}
            label={business.title}
          />
        }
      />
      {value.business.enabled && (
        <SettingItem
          title={evidence.title}
          sub={hiddenLine(hidden?.noEvidence, "beleg.hidden") ?? evidence.sub}
          control={
            <SwitchControl
              checked={value.business.requireEvidence}
              onChange={(requireEvidence) =>
                set({ ...value, business: { ...value.business, requireEvidence } })
              }
              label={evidence.title}
            />
          }
        />
      )}
      <SettingItem
        title={leisure.title}
        sub={hiddenLine(hidden?.private, "privat.hidden") ?? leisure.sub}
        control={
          <SwitchControl
            checked={value.private.enabled}
            onChange={(enabled) => set({ ...value, private: { enabled } })}
            label={leisure.title}
          />
        }
      />
      {setup?.calendarUnavailable && (
        <ErrorLine>
          {t(
            setup.calendarUnavailable === "pending"
              ? "settingsRows:trips.dienst.calendarPending"
              : "settingsRows:trips.dienst.calendarFailed"
          )}
        </ErrorLine>
      )}
      {failed && <ErrorLine>{t("settingsRows:trips.dienst.statusFailed")}</ErrorLine>}
    </>
  );
}
