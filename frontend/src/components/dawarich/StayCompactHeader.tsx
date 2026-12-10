import type { JSX } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { formatLocalClock, formatLocalDate } from "../../lib/format";
import { placeCategoryIcon, placeCategoryLabel } from "../../lib/placeCategoryDisplay";
import { toLocal } from "../../shared/time/zone";
import type { DawarichStay } from "../../lib/api/dawarichStays";
import { Icon } from "../ui/Icon";

/**
 * The whole question of a stop-based finding in one line: the category's line icon, the place,
 * and the time span. What the finding rests on sits behind the ⓘ next to it, never inline.
 */
export default function StayCompactHeader({
  row,
  open,
  onToggle,
  nameOverride,
  hint,
}: {
  row: DawarichStay;
  open: boolean;
  onToggle: () => void;
  /** The name as the form holds it (the user may have picked another). */
  nameOverride: string;
  /** A short suggestion beside the name, e.g. "Wahrscheinlich Laden". */
  hint?: string;
}): JSX.Element {
  const { t } = useTranslation(["trips", "places"]);
  const zone = row.evidence.zone;
  const from = row.times?.startAt?.local ?? toLocal(row.startAt, zone).local;
  const until = row.times?.endAt?.local ?? toLocal(row.endAt, zone).local;
  const sameDay = from.slice(0, 10) === until.slice(0, 10);
  const span = `${formatLocalDate(from)} ${formatLocalClock(from)}–${
    sameDay ? formatLocalClock(until) : `${formatLocalDate(until)} ${formatLocalClock(until)}`
  }`;
  const category = row.evidence.visit?.venue?.category ?? "other";
  const name = nameOverride || row.name || t("trips:dawarichStays.unnamed");
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="stay-compact">
      <span className="inline-flex">
        <Icon
          name={placeCategoryIcon(category)}
          size={18}
          label={placeCategoryLabel(t, category)}
        />
      </span>
      <h3 className="t-heading-sm">{name}</h3>
      <span className="t-caption">{span}</span>
      {hint && (
        <span className="t-caption" data-testid="stay-hint">
          {hint}
        </span>
      )}
      <button
        type="button"
        className="t-caption underline"
        aria-expanded={open}
        aria-label={t("trips:dawarichStays.compact.details")}
        data-testid="stay-details-toggle"
        onClick={onToggle}
      >
        ⓘ
      </button>
    </div>
  );
}
