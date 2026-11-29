import { useState, type JSX, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Card } from "../../../components/ui/Card";
import Toggletip from "../../../components/ui/Toggletip";
import { useTranslation } from "../../../hooks/useTranslation";
import type { AbstainReason, Coverage } from "../../../lib/api/timeAtPlaces";

const NS = "track:timeAtPlaces";
/** Day links shown before "show all". */
const DAYS_SHOWN = 12;

/** "gemessen an 212 von 230 Tagen" — every figure says what it rests on. */
export function CoverageLine({ coverage }: { coverage: Coverage }): JSX.Element {
  const { t } = useTranslation(["track"]);
  return (
    <p className="t-caption" style={{ margin: 0 }} data-testid="tap-coverage">
      {t(`${NS}.coverage`, { measured: coverage.measuredDays, total: coverage.totalDays })}
    </p>
  );
}

/** Why a figure is not shown: a reason, never a 0. */
export function AbstainText({ reason }: { reason: AbstainReason }): JSX.Element {
  const { t } = useTranslation(["track"]);
  return (
    <p className="t-body" style={{ margin: 0, color: "var(--ts-muted)" }} data-testid="tap-abstain">
      {t(`${NS}.reasons.${reason}`)}
    </p>
  );
}

/** The days a figure rests on, each opening its day on the map (provenance). */
export function DayLinks({ days }: { days: readonly string[] }): JSX.Element | null {
  const { t } = useTranslation(["track"]);
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState(false);
  if (days.length === 0) return null;
  const shown = all ? days : days.slice(0, DAYS_SHOWN);
  return (
    <div className="flex flex-col" style={{ gap: 4 }}>
      <button
        type="button"
        className="t-caption"
        style={{
          textAlign: "left",
          background: "none",
          border: 0,
          padding: 0,
          cursor: "pointer",
          color: "var(--ts-accent)",
        }}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {t(`${NS}.days`, { count: days.length })}
      </button>
      {open ? (
        <span className="flex flex-wrap t-caption" style={{ gap: "4px 10px" }}>
          {shown.map((d) => (
            <Link key={d} to={`/track/${d}`}>
              {d}
            </Link>
          ))}
          {!all && days.length > DAYS_SHOWN ? (
            <button
              type="button"
              className="t-caption"
              style={{
                background: "none",
                border: 0,
                padding: 0,
                cursor: "pointer",
                color: "var(--ts-accent)",
              }}
              onClick={() => setAll(true)}
            >
              {t(`${NS}.allDays`)}
            </button>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}

/** One figure: title with ⓘ, the value or the reason it is not shown, coverage and days. */
export default function FigureCard({
  id,
  title,
  info,
  reason,
  coverage,
  days,
  children,
}: {
  id: string;
  title: string;
  info: string;
  reason: AbstainReason | null;
  coverage: Coverage;
  days: readonly string[];
  children: ReactNode;
}): JSX.Element {
  return (
    <Card
      data-testid={`tap-${id}`}
      style={{ display: "flex", flexDirection: "column", gap: 8, minWidth: 0 }}
    >
      <h2 className="t-card-title flex items-center" style={{ gap: 6, margin: 0 }}>
        {title}
        <Toggletip content={info} subject={title} />
      </h2>
      {reason ? <AbstainText reason={reason} /> : children}
      <CoverageLine coverage={coverage} />
      <DayLinks days={days} />
    </Card>
  );
}
