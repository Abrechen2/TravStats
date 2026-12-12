import type { ReactNode } from "react";
import { Link } from "react-router-dom";

import { useTranslation } from "../../../hooks/useTranslation";
import type { ZoneCardOption, ZoneCardRow } from "../../../lib/api/zoneCompletion";
import { Icon } from "../../ui/Icon";

/**
 * One entry the zone completion does not decide, as a radio group: each answer the server offered
 * plus "leave as is". Nothing is selected until the account picks (owner, 2026-12-12: never a
 * default). A picked and written entry shows its answer instead of the group.
 */

/** The value of "leave as is": kept in the picks, never sent. */
export const LEAVE = "";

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
    const at = o.sample?.after ?? "–";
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
            answer: row.sample?.after ?? row.zone ?? "–",
            status: t(`pendingUpdates:zoneCompletion.rowStatus.${row.status}`, {
              defaultValue: row.status,
            }),
          })}
        </p>
      ) : (
        <div className="flex flex-col gap-1">
          {[
            ...row.options.map((o) => ({ key: o.key, text: label(o) })),
            { key: LEAVE, text: t("pendingUpdates:zoneCompletion.choice.leave") },
          ].map((o) => (
            <label key={o.key || "leave"} className="flex items-center gap-2">
              <input
                type="radio"
                name={name}
                value={o.key}
                disabled={!open}
                checked={value === o.key}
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
