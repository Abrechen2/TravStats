import type { JSX } from "react";
import { useSuggestionSwitchesStore } from "../../store/suggestionSwitchesStore";
import { saveSwitch } from "../../store/confirmedSettings";
import { SettingItem, SwitchControl, useSettingWrite } from "../ui/settings";
import { useRowCopy } from "./rowCopy";

/**
 * "Fahrten abfragen" (owner, 2026-12-03): whether the inbox asks what each day segment was.
 * Off by default: what the user does not say is car, and a track on rails is a train.
 * Writes at once and shows its save state; the inbox reads the value only once the server
 * confirmed it. Open questions stay stored while it is off.
 */
export default function JourneySuggestionsRow(): JSX.Element {
  const copy = useRowCopy("trips")("jfrag");
  const saved = useSuggestionSwitchesStore((s) => s.journeySuggestions);
  const write = useSettingWrite<boolean>("trips.suggestions.journeySuggestions", saved, (on, o) =>
    saveSwitch("journeySuggestions", on, o)
  );
  return (
    <SettingItem
      title={copy.title}
      sub={copy.sub}
      help={copy.help}
      save={write}
      control={<SwitchControl checked={write.value} onChange={write.choose} label={copy.title} />}
    />
  );
}
