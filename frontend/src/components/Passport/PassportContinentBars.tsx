import { alpha, token } from "../ui";
import { useTranslation } from "../../hooks/useTranslation";
import { ContinentMark } from "../common/ContinentMark";

/** Visited countries per continent row, as bars against the catalogue's count. */
export default function PassportContinentBars({
  bars,
}: {
  bars: ReadonlyArray<{ key: string; visited: number; total: number }>;
}): JSX.Element {
  const { t } = useTranslation(["passport"]);
  const max = Math.max(1, ...bars.map((b) => b.visited));
  return (
    <ul className="space-y-3" data-testid="passport-continent-bars">
      {bars.map((row) => (
        <li key={row.key}>
          <div className="flex items-baseline justify-between text-sm mb-1">
            <ContinentMark>{t(`passport:continents.${row.key}`)}</ContinentMark>
            <span style={{ color: token("muted"), fontVariantNumeric: "tabular-nums" }}>
              <strong style={{ color: token("text") }}>{row.visited}</strong>
              {" / "}
              {row.total}
            </span>
          </div>
          <div
            className="h-2 rounded-full overflow-hidden"
            style={{ background: alpha(token("text"), 10) }}
          >
            <div
              className="h-full rounded-full"
              style={{ width: `${(row.visited / max) * 100}%`, background: token("accent") }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}
