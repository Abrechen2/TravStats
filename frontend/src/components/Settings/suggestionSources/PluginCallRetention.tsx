import { useState, type JSX } from "react";
import { useTranslation } from "../../../hooks/useTranslation";
import { Field, Select } from "../../ui/Field";
import { SettingItem } from "../../ui/settings";
import InlineError from "../../ui/InlineError";
import { suggestionPluginsApi } from "../../../lib/api/suggestionPlugins";

const NS = "suggestionSources:plugins.retention";
/** Days; 0 keeps every call. */
const OPTIONS = [30, 90, 180, 365, 0] as const;

/**
 * "Anfragen aufbewahren": how long each call to a plugin (time, rounded coordinates, outcome)
 * is kept before the nightly retention deletes it. The hourly/daily limits count only the last
 * 24 h, so a shorter setting never lifts them.
 */
export default function PluginCallRetention({
  days,
  disabled,
  onSaved,
}: {
  days: number;
  disabled: boolean;
  onSaved: (days: number) => void;
}): JSX.Element {
  const { t } = useTranslation(["suggestionSources"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const choices = (OPTIONS as readonly number[]).includes(days) ? [...OPTIONS] : [...OPTIONS, days];
  const save = async (next: number) => {
    setBusy(true);
    setError(false);
    try {
      onSaved(await suggestionPluginsApi.setCallRetentionDays(next));
    } catch (e) {
      console.warn("plugin call retention could not be saved", e);
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <SettingItem title={t(`${NS}.title`)} help={t(`${NS}.help`)}>
      <Field label={t(`${NS}.label`)} htmlFor="plugin-call-retention">
        <Select
          id="plugin-call-retention"
          value={days}
          disabled={disabled || busy}
          onChange={(e) => void save(Number(e.target.value))}
        >
          {choices.map((d) => (
            <option key={d} value={d}>
              {d === 0 ? t(`${NS}.keep`) : t(`${NS}.days`, { count: d })}
            </option>
          ))}
        </Select>
      </Field>
      {error && <InlineError>{t(`${NS}.error`)}</InlineError>}
    </SettingItem>
  );
}
