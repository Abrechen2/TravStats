import { useMemo, useState } from "react";
import type { JSX, ReactNode } from "react";

import { useTranslation } from "../../hooks/useTranslation";
import { useSettingsStore } from "../../store/settingsStore";
import {
  DEFAULT_STAYS_QUERY,
  STAYS_PAGE_SIZE,
  selectStays,
  stayYears,
  type StayPurposeFilter,
  type StaySortKey,
  type StaysListQuery,
} from "../../lib/lodging/staysListModel";
import type { LodgingStay, StayStatus } from "../../types/lodging";
import Button from "../ui/Button";

interface Props {
  stays: readonly LodgingStay[];
  tripNameById: Readonly<Record<string, string>>;
  /** A stay that must be on screen whatever the filters say (a package link points at it). */
  pinnedStayId?: string | null;
  renderRow: (stay: LodgingStay) => ReactNode;
}

const STATUSES: StayStatus[] = ["scheduled", "in_progress", "completed", "cancelled"];
const SORTS: StaySortKey[] = ["date", "nights", "price", "rating"];
const PURPOSES: StayPurposeFilter[] = ["private", "business", "unknown"];
const CONTROL =
  "min-h-11 rounded-md border border-[var(--color-border)] bg-[var(--bg-surface)] px-2 text-sm text-[var(--text-primary)]";

/**
 * The stays of a house as one scroll box with a toolbar: search (trip, room, booking number), sort
 * (date, nights, price, rating) and filters (year, status, purpose). Rows are rendered in steps of
 * {@link STAYS_PAGE_SIZE} with "load more", so a hundred stays stay smooth.
 */
export function LodgingStaysList({
  stays,
  tripNameById,
  pinnedStayId,
  renderRow,
}: Props): JSX.Element {
  const { t } = useTranslation(["lodging"]);
  const baseCurrency = useSettingsStore((s) => s.baseCurrency);
  const [query, setQuery] = useState<StaysListQuery>(DEFAULT_STAYS_QUERY);
  const [limit, setLimit] = useState(STAYS_PAGE_SIZE);
  const years = useMemo(() => stayYears(stays), [stays]);
  const selected = useMemo(
    () => selectStays(stays, query, { tripNameById, baseCurrency }),
    [stays, query, tripNameById, baseCurrency]
  );
  // The pinned stay is always inside the window, even when it is further down than the page.
  const pinnedIndex = pinnedStayId ? selected.findIndex((s) => s.id === pinnedStayId) : -1;
  const visible = selected.slice(0, Math.max(limit, pinnedIndex + 1));
  const change = (patch: Partial<StaysListQuery>): void => {
    setQuery((q) => ({ ...q, ...patch }));
    setLimit(STAYS_PAGE_SIZE);
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2" data-testid="lodging-stays-toolbar">
        <input
          type="search"
          value={query.search}
          onChange={(e) => change({ search: e.target.value })}
          placeholder={t("lodging:staysList.search")}
          aria-label={t("lodging:staysList.search")}
          data-testid="lodging-stays-search"
          className={`${CONTROL} min-w-0 flex-1 basis-48`}
        />
        <select
          aria-label={t("lodging:staysList.sort")}
          data-testid="lodging-stays-sort"
          value={query.sort}
          onChange={(e) => change({ sort: e.target.value as StaySortKey, ascending: false })}
          className={CONTROL}
        >
          {SORTS.map((k) => (
            <option key={k} value={k}>
              {t(`lodging:staysList.sortBy.${k}`)}
            </option>
          ))}
        </select>
        <Button
          aria-label={t("lodging:staysList.direction")}
          data-testid="lodging-stays-direction"
          onClick={() => change({ ascending: !query.ascending })}
        >
          {query.ascending ? "↑" : "↓"}
        </Button>
        <select
          aria-label={t("lodging:filter.year")}
          data-testid="lodging-stays-year"
          value={query.year}
          onChange={(e) => change({ year: e.target.value })}
          className={CONTROL}
        >
          <option value="all">{t("lodging:filter.allYears")}</option>
          {years.map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
        <select
          aria-label={t("lodging:staysList.status")}
          data-testid="lodging-stays-status"
          value={query.status}
          onChange={(e) => change({ status: e.target.value as StayStatus | "all" })}
          className={CONTROL}
        >
          <option value="all">{t("lodging:filter.allStatuses")}</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {t(`lodging:stayStatus.${s}`)}
            </option>
          ))}
        </select>
        <select
          aria-label={t("lodging:staysList.purpose")}
          data-testid="lodging-stays-purpose"
          value={query.purpose}
          onChange={(e) => change({ purpose: e.target.value as StayPurposeFilter })}
          className={CONTROL}
        >
          <option value="all">{t("lodging:staysList.allPurposes")}</option>
          {PURPOSES.map((p) => (
            <option key={p} value={p}>
              {t(`lodging:staysList.purposeOf.${p}`)}
            </option>
          ))}
        </select>
      </div>
      {/* A scroll box of its own rather than the page (owner, 2026-09-05), from md up only: a nested
          scroll area in a single-column page is a scroll trap on a phone. */}
      <div
        data-testid="lodging-stays-scroll"
        className="flex flex-col gap-2 md:max-h-[70vh] md:overflow-y-auto md:pr-1"
      >
        {selected.length === 0 ? (
          <p className="t-caption" data-testid="lodging-stays-none">
            {t("lodging:staysList.noMatch")}
          </p>
        ) : (
          visible.map((stay) => renderRow(stay))
        )}
        {visible.length < selected.length && (
          <Button
            data-testid="lodging-stays-more"
            onClick={() => setLimit(visible.length + STAYS_PAGE_SIZE)}
          >
            {t("lodging:staysList.loadMore", { count: selected.length - visible.length })}
          </Button>
        )}
      </div>
    </div>
  );
}
