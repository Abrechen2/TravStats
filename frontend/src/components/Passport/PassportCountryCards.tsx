import { useMemo, useState } from "react";
import { Chip, Pill, Select, token } from "../ui";
import { useTranslation } from "../../hooks/useTranslation";
import { FlagImg } from "../../lib/countryFlag";
import type { PassportContinentGroup } from "../../types/passport";
import { countryName } from "./countryName";
import { CONTINENT_KEY } from "./PassportMilestones";
import {
  CARD_SORTS,
  EVIDENCE_STATE_TOKEN,
  visibleCards,
  type CardSort,
  type CountryView,
} from "./passportView";

/** The evidence badge of a card: Belegt / Umstieg / Prüfen, or "Track: Aufenthalt". */
export function EvidenceBadge({ view }: { view: CountryView }): JSX.Element {
  const { t } = useTranslation(["passport"]);
  const label = view.uncertain
    ? t("passport:countries.visitUncertain")
    : view.trackStay
      ? t("passport:badge.trackStay")
      : t(`passport:badge.${view.state}`);
  return (
    <Pill color={token(EVIDENCE_STATE_TOKEN[view.state])} dashed={view.state === "review"}>
      {label}
    </Pill>
  );
}

/**
 * "Länder" (borrowed from concept B): one card per country with flag,
 * continent, trips, days, places, first and last, and its evidence badge; a
 * continent filter and a sort. A card opens the country's details.
 */
export default function PassportCountryCards({
  views,
  groups,
  locale,
  onOpen,
}: {
  views: readonly CountryView[];
  groups: readonly PassportContinentGroup[];
  locale: string;
  onOpen: (view: CountryView) => void;
}): JSX.Element {
  const { t } = useTranslation(["passport"]);
  const [filter, setFilter] = useState("all");
  const [sort, setSort] = useState<CardSort>("recent");
  const cards = useMemo(
    () => visibleCards(views, groups, filter, sort, (c) => countryName(c, locale)),
    [views, groups, filter, sort, locale]
  );
  const year = (d: string | null, y: number | null) =>
    d ? d.slice(0, 4) : y !== null ? String(y) : "—";
  const fact = (label: string, value: string | number | null) => (
    <div>
      <dt className="text-[11px]" style={{ color: token("muted") }}>
        {label}
      </dt>
      <dd className="text-sm font-semibold" style={{ fontVariantNumeric: "tabular-nums" }}>
        {value ?? "—"}
      </dd>
    </div>
  );
  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <div
          className="flex flex-wrap gap-2"
          role="group"
          aria-label={t("passport:cards.filterLabel")}
        >
          <Chip active={filter === "all"} onClick={(): void => setFilter("all")}>
            {t("passport:cards.filterAll")}
          </Chip>
          {groups.map((g) => (
            <Chip key={g.key} active={filter === g.key} onClick={(): void => setFilter(g.key)}>
              {t(`passport:continents.${g.key}`)}
            </Chip>
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm" style={{ color: token("muted") }}>
          {t("passport:cards.sortLabel")}
          <Select value={sort} onChange={(e): void => setSort(e.target.value as CardSort)}>
            {CARD_SORTS.map((s) => (
              <option key={s} value={s}>
                {t(`passport:cards.sort.${s}`)}
              </option>
            ))}
          </Select>
        </label>
      </div>
      {cards.length === 0 ? (
        <p className="text-sm" style={{ color: token("muted") }}>
          {t("passport:cards.empty")}
        </p>
      ) : (
        <ul
          className="grid gap-3 grid-cols-1 md:grid-cols-2 xl:grid-cols-3"
          data-testid="passport-country-cards"
        >
          {cards.map((v) => (
            <li key={v.code}>
              <button
                type="button"
                onClick={(): void => onOpen(v)}
                className="w-full text-left rounded-2xl border p-4 min-h-[44px] flex flex-col gap-3"
                style={{ background: token("surface"), borderColor: token("border") }}
                data-testid={`country-card-${v.code}`}
              >
                <span className="flex items-center gap-3">
                  <FlagImg country={v.code} height={20} />
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold truncate">
                      {countryName(v.code, locale)}
                    </span>
                    <span className="block text-xs" style={{ color: token("muted") }}>
                      {v.continent
                        ? t(`passport:continentName.${CONTINENT_KEY[v.continent]}`)
                        : "—"}
                    </span>
                  </span>
                  <EvidenceBadge view={v} />
                </span>
                <dl className="grid grid-cols-5 gap-2">
                  {fact(t("passport:cards.trips"), v.trips)}
                  {fact(t("passport:cards.days"), v.days)}
                  {fact(t("passport:cards.places"), v.places)}
                  {fact(t("passport:cards.first"), year(v.firstDate, v.firstYear))}
                  {fact(t("passport:cards.last"), year(v.lastDate, v.lastYear))}
                </dl>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
