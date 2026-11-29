import { Toggletip, alpha, token } from "../ui";
import { useTranslation } from "../../hooks/useTranslation";
import type { Passport } from "../../types/passport";
import { WORLD_CONTINENTS, WORLD_COUNTRIES } from "./passportView";

interface Kpi {
  id: string;
  label: string;
  value: number;
  of: string;
  /** 0–1, drawn as a bar; null draws none. */
  share: number | null;
  delta: string;
  info: string;
}

/**
 * The four headline figures (passport-weltbilanz): countries of 195,
 * continents of 7, airports with their transfers, days abroad. Each carries a
 * one-line delta for the current (or the selected) year.
 */
export default function PassportKpis({
  passport,
  year,
  locale,
}: {
  passport: Passport;
  /** The selected year, or null for all years. */
  year: number | null;
  locale: string;
}): JSX.Element {
  const { t } = useTranslation(["passport"]);
  const s = passport.summary;
  const ins = passport.insights;
  const visited = s.visitedCountries ?? s.countries;
  const fmt = (n: number) => n.toLocaleString(locale);
  const delta = (count: number) =>
    year === null
      ? t("passport:kpi.deltaYear", { count, value: fmt(count) })
      : t("passport:kpi.deltaInYear", { count, value: fmt(count), year });
  const kpis: Kpi[] = [
    {
      id: "countries",
      label: t("passport:kpi.countries"),
      value: visited,
      of: t("passport:kpi.of", { total: WORLD_COUNTRIES }),
      share: visited / WORLD_COUNTRIES,
      delta: delta(s.newThisYear),
      info: t("passport:kpi.countriesInfo"),
    },
    {
      id: "continents",
      label: t("passport:kpi.continents"),
      value: s.continentsVisited,
      of: t("passport:kpi.of", { total: WORLD_CONTINENTS }),
      share: s.continentsVisited / WORLD_CONTINENTS,
      delta: delta(ins?.newContinentsThisYear ?? 0),
      info: t("passport:kpi.continentsInfo"),
    },
    {
      id: "airports",
      label: t("passport:kpi.airports"),
      value: s.airports,
      of: ins ? t("passport:kpi.transfers", { count: ins.transferAirports }) : "",
      share: null,
      delta: delta(ins?.newAirportsThisYear ?? 0),
      info: ins?.topAirport
        ? t("passport:kpi.airportsInfoTop", { iata: ins.topAirport.iata })
        : t("passport:kpi.airportsInfo"),
    },
    {
      id: "daysAbroad",
      label: t("passport:kpi.daysAbroad"),
      value: ins?.daysAbroad ?? 0,
      of: t("passport:kpi.daysAbroadOf"),
      share: null,
      delta:
        year === null
          ? t("passport:kpi.daysYear", { value: fmt(ins?.daysAbroadThisYear ?? 0) })
          : t("passport:kpi.daysInYear", { year }),
      info: t("passport:kpi.daysAbroadInfo"),
    },
  ];
  return (
    <dl className="grid grid-cols-2 lg:grid-cols-4 gap-3" data-testid="passport-kpis">
      {kpis.map((k) => (
        <div
          key={k.id}
          data-testid={`kpi-${k.id}`}
          className="rounded-2xl border p-4 flex flex-col gap-1.5"
          style={{ background: token("surface"), borderColor: token("border") }}
        >
          <dt
            className="flex items-center gap-1 text-xs font-semibold"
            style={{ color: token("muted") }}
          >
            {k.label}
            <Toggletip content={k.info} subject={k.label} />
          </dt>
          <dd className="flex items-baseline gap-2">
            <span
              className="text-3xl font-bold"
              style={{ fontVariantNumeric: "tabular-nums", color: token("text-bright") }}
            >
              {fmt(k.value)}
            </span>
            <span className="text-sm" style={{ color: token("muted") }}>
              {k.of}
            </span>
          </dd>
          {k.share !== null && (
            <div
              className="h-1.5 rounded-full overflow-hidden"
              style={{ background: alpha(token("text"), 10) }}
              role="presentation"
            >
              <div
                className="h-full rounded-full"
                style={{ width: `${Math.min(100, k.share * 100)}%`, background: token("accent") }}
              />
            </div>
          )}
          <dd className="text-xs" style={{ color: token("muted") }}>
            {k.delta}
          </dd>
        </div>
      ))}
    </dl>
  );
}
