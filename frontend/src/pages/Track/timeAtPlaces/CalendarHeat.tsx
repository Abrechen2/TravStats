import type { JSX } from "react";
import { token } from "../../../components/ui/tokens";
import type { DailyEntry } from "../../../lib/api/timeAtPlaces";
import { NS, useFormat } from "./useFormat";

const CELL = 14;
const GAP = 3;
const STEP = CELL + GAP;

/** Monday = 0 … Sunday = 6, from the day string alone (no host zone involved). */
const weekday = (day: string) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;

/**
 * Where a day went: office or home, the stronger of the two, shaded by its share
 * of the measured time. A day that was not measured is an outlined empty cell.
 */
export function cellStyle(d: DailyEntry): { fill: string; opacity: number; empty: boolean } {
  if (d.measuredMs === null || d.measuredMs <= 0) {
    return { fill: "none", opacity: 1, empty: true };
  }
  const office = d.officeMs ?? 0;
  const home = d.homeMs ?? 0;
  if (office === 0 && home === 0) return { fill: token("border"), opacity: 1, empty: false };
  const share = Math.max(office, home) / d.measuredMs;
  return {
    fill: office >= home ? token("accent") : token("info"),
    opacity: Math.min(1, 0.25 + 0.75 * share),
    empty: false,
  };
}

export default function CalendarHeat({ daily }: { daily: readonly DailyEntry[] }): JSX.Element {
  const { t, h } = useFormat();
  const first = daily[0]?.day;
  if (!first) return <></>;
  const offset = weekday(first);
  const weeks = Math.ceil((offset + daily.length) / 7);
  const width = weeks * STEP;
  const label = (d: DailyEntry) =>
    d.measuredMs === null
      ? t(`${NS}.heat.notMeasured`, { day: d.day })
      : t(`${NS}.heat.day`, {
          day: d.day,
          measured: h(d.measuredMs),
          home: d.homeMs === null ? "—" : h(d.homeMs),
          office: d.officeMs === null ? "—" : h(d.officeMs),
        });
  return (
    <div style={{ overflowX: "auto" }}>
      <svg
        role="img"
        aria-label={t(`${NS}.heat.title`)}
        width={width}
        height={7 * STEP}
        viewBox={`0 0 ${width} ${7 * STEP}`}
        data-testid="tap-heat-svg"
      >
        {daily.map((d, i) => {
          const pos = offset + i;
          const st = cellStyle(d);
          return (
            <rect
              key={d.day}
              data-testid="tap-heat-cell"
              data-day={d.day}
              data-empty={st.empty ? "1" : "0"}
              x={Math.floor(pos / 7) * STEP}
              y={(pos % 7) * STEP}
              width={CELL}
              height={CELL}
              rx={3}
              fill={st.fill}
              fillOpacity={st.opacity}
              stroke={st.empty ? token("border") : "none"}
              strokeDasharray={st.empty ? "2 2" : undefined}
            >
              <title>{label(d)}</title>
            </rect>
          );
        })}
      </svg>
    </div>
  );
}
