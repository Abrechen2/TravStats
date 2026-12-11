import { useMemo, type JSX, type ReactNode } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { formatDuration, formatLocalClock, formatLocalDate } from "../../lib/format";
import { toLocal } from "../../shared/time/zone";
import type { DawarichStay } from "../../lib/api/dawarichStays";
import { Icon } from "../ui/Icon";
import StayTileMap from "./StayTileMap";

export type StayAnswer = "charging" | "customer" | "place" | "none";
const ANSWERS: StayAnswer[] = ["charging", "customer", "place", "none"];

/**
 * One stop as a tile (owner, 2026-12-11): where, what, when, and "what was it?" as four buttons.
 * Everything the finding rests on stays behind ⓘ.
 */
export default function StayTile({
  row,
  title,
  preset,
  active,
  busy,
  detailsOpen,
  onToggle,
  onAnswer,
  pending,
  tripName,
  onUndo,
  children,
}: {
  row: DawarichStay;
  title: string;
  preset: StayAnswer | null;
  /** The answer whose follow-up is open below the buttons. */
  active: StayAnswer | null;
  busy: boolean;
  detailsOpen: boolean;
  onToggle: () => void;
  onAnswer: (answer: StayAnswer) => void;
  /** The label of an answer waiting to be sent; the buttons give way to it. */
  pending: string | null;
  tripName: string | null;
  onUndo: () => void;
  children?: ReactNode;
}): JSX.Element {
  const { t } = useTranslation(["trips"]);
  const text = (key: string) => t(`trips:dawarichStays.tile.${key}`);
  const from = row.times?.startAt?.local ?? toLocal(row.startAt, row.zone).local;
  const minutes = useMemo(
    () => (Date.parse(row.endAt) - Date.parse(row.startAt)) / 60_000,
    [row.startAt, row.endAt]
  );
  return (
    <div className="grid gap-2" data-testid="stay-tile">
      <StayTileMap lat={row.lat} lon={row.lon} />
      <div className="flex items-start justify-between gap-2">
        <h3 className="t-heading-sm min-w-0 wrap-break-word">{title}</h3>
        <button
          type="button"
          className="t-caption min-h-8 min-w-8"
          aria-expanded={detailsOpen}
          aria-label={t("trips:dawarichStays.compact.details")}
          data-testid="stay-details-toggle"
          onClick={onToggle}
        >
          ⓘ
        </button>
      </div>
      <p className="t-caption">
        {formatLocalDate(from)} · {formatLocalClock(from)} · {formatDuration(minutes)}
      </p>
      {pending ? (
        <div className="flex flex-wrap items-center gap-2" role="status" data-testid="stay-undo">
          <span className="inline-flex items-center gap-1">
            <Icon name="check" size={16} />
            {pending}
            {tripName ? ` · ${tripName}` : ""}
          </span>
          <button type="button" className="btn-secondary" onClick={onUndo}>
            {text("undo")}
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {ANSWERS.map((answer) => (
            <button
              key={answer}
              type="button"
              className={preset === answer ? "btn-primary" : "btn-secondary"}
              aria-expanded={answer === "customer" ? active === "customer" : undefined}
              disabled={busy}
              data-testid={`stay-answer-${answer}`}
              aria-label={answer === "none" ? text(answer) : undefined}
              title={answer === "none" ? text(answer) : undefined}
              onClick={() => onAnswer(answer)}
            >
              {answer === "none" ? <Icon name="x" size={16} /> : text(answer)}
            </button>
          ))}
        </div>
      )}
      {!pending && children}
    </div>
  );
}
