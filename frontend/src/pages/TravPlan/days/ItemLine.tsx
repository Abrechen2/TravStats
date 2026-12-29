import { Button, Select } from "../../../components/ui";
import { useTranslation } from "../../../hooks/useTranslation";
import type { PlanItem, PlanOperation, PlanState } from "../../../lib/api/travplan";
import { entryRecord } from "../planContext";
import { formatMinutes } from "../route/routeModel";
import { planDay } from "../format";

/** The operation that moves an entry to another day, keeping its time and everything else. */
export function moveItem(item: PlanItem, day: string): PlanOperation {
  return { type: "upsert", collection: "items", value: entryRecord({ ...item, day }) };
}

/**
 * The operation that takes an idea's entry off its day, back among the unplanned ideas. Only an
 * entry that belongs to an idea can go back; any other entry would vanish from the day plan.
 */
export function unplanItem(state: Pick<PlanState, "ideas">, item: PlanItem): PlanOperation | null {
  if (!state.ideas.some((i) => i.itemId === item.id)) return null;
  return { type: "upsert", collection: "items", value: entryRecord({ ...item, day: null }) };
}

/**
 * One planned entry on a day, with "move to another day" and, for an idea, "back to the ideas".
 * A booked entry stays where its booking puts it.
 */
export function ItemLine({
  item,
  state,
  days,
  busy,
  onWrite,
  onEdit,
}: {
  item: PlanItem;
  state: PlanState;
  days: string[];
  busy: boolean;
  onWrite: (op: PlanOperation) => void;
  onEdit?: () => void;
}) {
  const { t } = useTranslation("travplan"),
    fixed = item.booked || item.bookingId !== null,
    back = unplanItem(state, item);
  return (
    <li className="flex flex-wrap items-center" style={{ gap: "var(--ts-space-sm)" }}>
      <span className="t-body min-w-0 flex-1">
        {item.time ? <span className="t-caption">{item.time} </span> : null}
        {item.title}
        {item.place && item.place !== item.title ? (
          <span className="t-caption"> · {item.place}</span>
        ) : null}
        {item.duration ? (
          <span className="t-caption"> · {formatMinutes(item.duration)}</span>
        ) : null}
        {item.note && <span className="t-caption block break-words">{item.note}</span>}
      </span>
      {!fixed && onEdit && (
        <Button
          disabled={busy}
          onClick={onEdit}
          aria-label={t("camper.edit", { title: item.title })}
        >
          {t("edit")}
        </Button>
      )}
      {!fixed && (
        <Select
          aria-label={t("days.moveItem", { title: item.title })}
          value={item.day ?? ""}
          disabled={busy}
          onChange={(e) => e.target.value !== item.day && onWrite(moveItem(item, e.target.value))}
          style={{ width: "11rem", flex: "none" }}
        >
          {days.map((d) => (
            <option key={d} value={d}>
              {planDay(d)}
            </option>
          ))}
        </Select>
      )}
      {!fixed && back && (
        <Button
          disabled={busy}
          aria-label={t("days.unplanItem", { title: item.title })}
          onClick={() => onWrite(back)}
        >
          {t("days.unplan")}
        </Button>
      )}
    </li>
  );
}
