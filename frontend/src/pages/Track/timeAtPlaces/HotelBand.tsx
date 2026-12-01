import type { JSX } from "react";
import { token } from "../../../components/ui/tokens";
import type { StayFigure } from "../../../lib/api/timeAtPlaces";
import { HOUR_MS, NS, useFormat } from "./useFormat";

const DAY_MS = 86_400_000;
const spanDays = (s: StayFigure) =>
  Math.max(
    1,
    Math.round(
      (Date.parse(`${s.untilDay}T00:00:00Z`) - Date.parse(`${s.fromDay}T00:00:00Z`)) / DAY_MS
    )
  );

/**
 * One band per stay: the long track is the booked span, the solid part inside it
 * the time actually measured there. Nights are written only where the stay names
 * them; the band's length comes from the dates, which are always known.
 */
export default function HotelBand({ stays }: { stays: readonly StayFigure[] }): JSX.Element {
  const { t, h } = useFormat();
  const longest = Math.max(1, ...stays.filter((s) => s.value).map(spanDays));
  return (
    <ul className="flex flex-col" style={{ gap: 10, margin: 0, padding: 0, listStyle: "none" }}>
      {stays.map((st) => {
        const days = spanDays(st);
        const v = st.value;
        const present = v ? Math.min(1, v.presenceMs / (days * 24 * HOUR_MS)) : 0;
        return (
          <li
            key={st.stayId}
            data-testid="tap-hotel-band"
            className="flex flex-col"
            style={{ gap: 3 }}
          >
            <div className="t-body flex flex-wrap justify-between" style={{ gap: 8 }}>
              <span>{st.name}</span>
              <span className="t-caption tabular-nums">
                {v
                  ? v.nights === null
                    ? t(`${NS}.hotels.stayLineUnknown`, { presence: h(v.presenceMs) })
                    : t(`${NS}.hotels.stayLine`, { nights: v.nights, presence: h(v.presenceMs) })
                  : t(`${NS}.short.${st.reason ?? "noData"}`)}
              </span>
            </div>
            {v ? (
              <svg width="100%" height={12} aria-hidden="true">
                <rect
                  x="0"
                  y="0"
                  height="12"
                  rx="4"
                  width={`${(days / longest) * 100}%`}
                  fill={token("border")}
                />
                <rect
                  x="0"
                  y="3"
                  height="6"
                  rx="3"
                  width={`${(days / longest) * present * 100}%`}
                  fill={token("domain-hotel")}
                />
              </svg>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
