import { localStamp } from "./rowText";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import { useTranslation } from "../../../hooks/useTranslation";
import type { ZoneCardOption, ZoneCardRow } from "../../../lib/api/zoneCompletion";
import { Icon } from "../../ui/Icon";

/**
 * One entry the zone completion offers answers for, as a radio group: each answer the server
 * offered plus "leave as is". An entry with a default (a legacy flight) starts on it and a
 * confirmation writes it unless the account picks otherwise (owner, 2026-12-13); one without
 * starts on nothing. A picked and written entry shows its answer instead of the group.
 */

/** The value of "leave as is": sent with the picks, so an entry's default is not applied to it. */
export const LEAVE = "keep";

interface Props {
  row: ZoneCardRow;
  /** Whether picks can still be made (the card's run is open). */
  open: boolean;
  value: string | undefined;
  onPick: (rowId: string, key: string) => void;
  legend: ReactNode;
  /** Shown between the legend and the answers (a legacy flight's two readings). */
  children?: ReactNode;
  showZone: boolean;
}

export function useOptionLabel(showZone: boolean): (o: ZoneCardOption) => string {
  const { t } = useTranslation(["pendingUpdates"]);
  return (o) => {
    const at = localStamp(o.sample?.after);
    if (o.reading && o.flight) {
      const kind = t(`pendingUpdates:zoneCompletion.choice.flight.${o.reading}`);
      return `${kind} · ${localStamp(o.flight.departure)} → ${localStamp(o.flight.arrival)} · ${o.flight.minutes} min`;
    }
    if (o.reading) return t(`pendingUpdates:zoneCompletion.choice.reading.${o.reading}`, { at });
    const gap = o.gap ? t(`pendingUpdates:zoneCompletion.choice.gap.${o.gap}`, { at }) : null;
    if (!gap) return t("pendingUpdates:zoneCompletion.choice.zone", { zone: o.zone, at });
    return showZone ? `${o.zone} · ${gap}` : gap;
  };
}

export default function ZoneChoiceRow({
  row,
  open,
  value,
  onPick,
  legend,
  children,
  showZone,
}: Props): JSX.Element {
  const { t } = useTranslation(["pendingUpdates"]);
  const label = useOptionLabel(showZone);
  const name = `zone-choice-${row.id}`;
  const chosen = row.zoneSource === "chosen";
  const suggested = row.evidence?.defaultKey;
  // An entry an earlier confirmation of this run already left as it is starts on "leave as is".
  const fallback =
    row.status === "kept" ? LEAVE : typeof suggested === "string" ? suggested : undefined;
  const selected = value ?? fallback;
  return (
    <fieldset
      className="text-sm"
      style={{
        marginTop: "var(--ts-space-sm)",
        padding: "var(--ts-space-sm)",
        border: "1px solid var(--ts-border)",
        borderRadius: 8,
      }}
      data-testid={`zone-choice-${row.rowId}-${row.part}`}
    >
      <legend style={{ padding: "0 4px" }}>
        {legend} {row.link && <Link to={row.link}>{t("pendingUpdates:zoneCompletion.open")}</Link>}
      </legend>
      {children}
      {chosen ? (
        <p className="flex items-center gap-1" role="status">
          <Icon name="check" />
          {t("pendingUpdates:zoneCompletion.choice.chosen", {
            answer: row.sample?.after ? localStamp(row.sample.after) : (row.zone ?? "–"),
            status: t(`pendingUpdates:zoneCompletion.rowStatus.${row.status}`, {
              defaultValue: row.status,
            }),
          })}
        </p>
      ) : (
        <div className="flex flex-col gap-1">
          {[
            ...row.options.map((o) => ({
              key: o.key,
              text:
                o.key === suggested
                  ? `${label(o)} (${t("pendingUpdates:zoneCompletion.choice.suggested")})`
                  : label(o),
            })),
            { key: LEAVE, text: t("pendingUpdates:zoneCompletion.choice.leave") },
          ].map((o) => (
            <label key={o.key || "leave"} className="flex items-center gap-2">
              <input
                type="radio"
                name={name}
                value={o.key}
                disabled={!open}
                checked={selected === o.key}
                onChange={() => onPick(row.id, o.key)}
              />
              {o.text}
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}
