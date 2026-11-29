import { alpha, token } from "../ui";
import { useTranslation } from "../../hooks/useTranslation";

/**
 * "Länder über die Jahre": new visited countries per year as compact bars.
 * The selected year is highlighted; every bar is labelled for a screen reader.
 */
export default function PassportYearsChart({
  years,
  selected,
}: {
  years: ReadonlyArray<{ year: number; count: number }>;
  selected: number | null;
}): JSX.Element {
  const { t } = useTranslation(["passport"]);
  if (years.length === 0) {
    return (
      <p className="text-sm" style={{ color: token("muted") }}>
        {t("passport:years.empty")}
      </p>
    );
  }
  const max = Math.max(1, ...years.map((y) => y.count));
  return (
    <ul className="flex items-end gap-1 h-36" data-testid="passport-years-chart">
      {years.map((y) => {
        const on = selected === null || selected === y.year;
        return (
          <li
            key={y.year}
            className="flex-1 min-w-0 h-full flex flex-col items-center justify-end gap-1"
            aria-label={t("passport:years.bar", { year: y.year, count: y.count })}
          >
            <span
              className="text-[11px]"
              style={{ color: token("muted"), fontVariantNumeric: "tabular-nums" }}
            >
              {y.count > 0 ? y.count : ""}
            </span>
            <span
              className="w-full rounded-t"
              style={{
                height: `${Math.max(2, (y.count / max) * 100)}%`,
                background: on ? token("accent") : alpha(token("accent"), 35),
              }}
            />
            <span className="text-[10px]" style={{ color: token("faint") }} aria-hidden="true">
              {String(y.year).slice(2)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
