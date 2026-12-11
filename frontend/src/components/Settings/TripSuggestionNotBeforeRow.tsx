import type { JSX } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { saveSwitch } from "../../store/confirmedSettings";
import { useSuggestionSwitchesStore } from "../../store/suggestionSwitchesStore";
import DateField from "../ui/DateField";
import { LinkButton, SettingItem, useSettingWrite } from "../ui/settings";
import { useSettingItem } from "../ui/settings/itemContext";
import { useRowCopy } from "./rowCopy";

/** The day field and its "remove" button; reads the row's id and lock from the item. */
function NotBeforeControl({
  value,
  onChange,
}: {
  value: string | null;
  onChange: (next: string | null) => void;
}): JSX.Element {
  const { t } = useTranslation(["settingsRows"]);
  const { id, locked, describedBy } = useSettingItem();
  return (
    <span style={{ display: "inline-flex", gap: 8, alignItems: "center" }}>
      <DateField
        id={id}
        inline
        value={value ?? ""}
        disabled={locked}
        aria-describedby={describedBy}
        // A cleared or half-typed field is "" and means no cut-off; the field never emits an
        // invalid day.
        onChange={(event) => onChange(event.target.value === "" ? null : event.target.value)}
      />
      {value !== null && (
        <LinkButton onClick={() => onChange(null)}>
          {t("settingsRows:trips.vorab.clear")}
        </LinkButton>
      )}
    </span>
  );
}

/**
 * "Keine Reisevorschläge vor <Datum>" (owner, 2026-12-11): the cut-off for the inbox's trip
 * suggestions — proposals and TravTrack questions about days before it are never offered.
 * Only while trip suggestions are on; saved through the confirmed write queue, so a refusal
 * stays on the row.
 */
export default function TripSuggestionNotBeforeRow(): JSX.Element | null {
  const on = useSuggestionSwitchesStore((s) => s.trips);
  const saved = useSuggestionSwitchesStore((s) => s.tripNotBefore);
  const row = useRowCopy("trips");
  const write = useSettingWrite<string | null>("trips.suggestions.notBefore", saved, (v, o) =>
    saveSwitch("tripNotBefore", v, o)
  );
  if (!on) return null;
  const copy = row("vorab");
  return (
    <SettingItem
      title={copy.title}
      sub={copy.sub}
      help={copy.help}
      save={write}
      control={<NotBeforeControl value={write.value} onChange={write.choose} />}
    />
  );
}
