import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JSX, ReactNode } from "react";
import { useNavigate } from "react-router-dom";

import { SkeletonTable } from "../components/SkeletonLoader";
import AppShell from "../components/ui/AppShell";
import Button from "../components/ui/Button";
import EmptyState from "../components/ui/EmptyState";
import { Icon } from "../components/ui/Icon";
import { SectionLabel } from "../components/ui/StatTile";
import LogbookTabs from "../components/table/LogbookTabs";
import ListFilterBar, { FilterField, PANEL_SELECT_CLASS } from "../components/table/ListFilterBar";
import ListSummaryStrip from "../components/table/ListSummaryStrip";
import ListEmptyState from "../components/table/ListEmptyState";
import ListLoadFailed, { loadFailureLog } from "../components/table/ListLoadFailed";
import { navigateAfterSave } from "../components/form";
import KindReviewNotice from "../components/Roadtrips/KindReviewNotice";
import NewRoadtripDialog from "../components/Roadtrips/NewRoadtripDialog";
import {
  ROADTRIP_COLUMN_IDS,
  ROADTRIP_COLUMN_LAYOUT,
  RoadtripTableRow,
} from "../components/Roadtrips/RoadtripTableRow";
import { Table, type TableColumn } from "../components/ui/Table";
import { useTableHints } from "../components/ui/useTableHints";
import UnderwayCard from "../components/Roadtrips/UnderwayCard";
import { useTranslation } from "../hooks/useTranslation";
import { roadtripsApi } from "../lib/api/roadtrips";
import { usePurposeFilterState } from "../lib/purposeFilter";
import { roadtripSummaryFigures } from "../lib/roadtrip/roadtripSummaryFigures";
import { groupRoadtrips, roadtripPhase } from "../lib/roadtrip/roadtripView";
import { useTodayZone } from "../hooks/useTodayZone";
import { todayIn } from "../shared/time";
import type { StoredRoadtripVehicle } from "../shared/tour/roadtrip";
import type { RoadtripSummary } from "../types/roadtrip";
import {
  stringParam,
  useQuerySearch,
  useQueryState,
  type QueryCodec,
} from "../hooks/useQueryState";
import { useScrollRestoreReady } from "../lib/navigation/scrollMemory";

function Section({ label, children }: { label: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <section className="flex flex-col" style={{ gap: "var(--ts-space-md)" }}>
      <SectionLabel>{label}</SectionLabel>
      {children}
    </section>
  );
}

/** Loose match over what a reader remembers a trip by. */
function matches(r: RoadtripSummary, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  return [r.name, r.vehicleName, r.tripName, ...r.countries]
    .filter((v): v is string => Boolean(v))
    .some((v) => v.toLowerCase().includes(q));
}

/**
 * Every roadtrip the reader owns (design 2026-09-25, board 1): the one they
 * are on right now first, then what is planned, then the past by year.
 *
 * Loading, failed and empty stay three different pictures, for the reason
 * every list here keeps them apart: "nothing yet" and "we could not ask"
 * look identical as an empty grid.
 */
export default function RoadtripsPage(): JSX.Element {
  const { active: purposeActive } = usePurposeFilterState();
  const { t } = useTranslation(["roadtrips", "common"]);
  const navigate = useNavigate();
  const todayZone = useTodayZone();
  const today = useMemo(() => todayIn(todayZone), [todayZone]);

  const [rows, setRows] = useState<RoadtripSummary[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [loadLog, setLoadLog] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  // List state in the URL (2026-11-23): Back from a roadtrip and a reload keep it.
  const [query, setQuery] = useQuerySearch();
  const [vehicle, setVehicle] = useQueryState<StoredRoadtripVehicle | "">(
    "vehicle",
    "",
    stringParam as QueryCodec<StoredRoadtripVehicle | "">
  );
  useScrollRestoreReady(rows !== null || loadError);

  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const load = useCallback(async (): Promise<void> => {
    setLoadError(false);
    try {
      const data = await roadtripsApi.list();
      if (mountedRef.current) setRows(data);
    } catch (err) {
      if (!mountedRef.current) return;
      setRows(null);
      setLoadError(true);
      setLoadLog(loadFailureLog(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const vehiclesInUse = useMemo(
    () => [...new Set((rows ?? []).flatMap((r) => (r.vehicle ? [r.vehicle] : [])))],
    [rows]
  );
  const shown = useMemo(
    () =>
      (rows ?? []).filter((r) => matches(r, query) && (vehicle === "" || r.vehicle === vehicle)),
    [rows, query, vehicle]
  );
  const groups = useMemo(() => groupRoadtrips(shown, today), [shown, today]);

  const tableHints = useTableHints();
  const columns: TableColumn[] = ROADTRIP_COLUMN_IDS.map((id) => ({
    key: id,
    ...ROADTRIP_COLUMN_LAYOUT[id],
    label: t(`roadtrips:list.columns.${id}`),
  }));
  // The roadtrip on the road now is a notice above the lists, not a row in one.
  const table = (list: RoadtripSummary[]): JSX.Element => (
    <Table columns={columns} label={t("roadtrips:pageTitle")} {...tableHints}>
      {list.map((r) => (
        <RoadtripTableRow
          key={r.id}
          roadtrip={r}
          phase={roadtripPhase(r.startDate, r.endDate, today)}
          columns={columns}
          onOpen={() => navigate(`/roadtrips/${r.id}`)}
        />
      ))}
    </Table>
  );

  const resetFilters = (): void => {
    setQuery("");
    setVehicle("");
  };

  return (
    <AppShell>
      {/* Every other logbook page has carried these since round 4; this one
          was missed, so a reader who reached roadtrips had no way back to
          another area except the header menu (owner, 2026-09-28). */}
      <LogbookTabs />
      {/* The header every logbook carries (forgejo#197): title left, the
          add button right, the filter bar under it. The rows are the shared
          table; only the trip on the road now stays a card above them. */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h1 className="t-screen-title">{t("roadtrips:pageTitle")}</h1>
        <button
          type="button"
          onClick={() => setCreating(true)}
          className="btn-primary flex items-center gap-2 whitespace-nowrap"
        >
          <span>+</span>
          <span>{t("roadtrips:newRoadtrip")}</span>
        </button>
      </div>

      <ListSummaryStrip
        purposeDomain="roadtrip"
        figures={roadtripSummaryFigures(shown, {
          roadtrips: (count: number) => t("roadtrips:list.summary.roadtrips", { count }),
          countries: (count: number) => t("roadtrips:list.summary.countries", { count }),
          stations: (count: number) => t("roadtrips:list.summary.stations", { count }),
        })}
        filtered={query.length > 0 || vehicle !== ""}
        filteredLabel={t("common:filters.filtered")}
        unknown={rows === null || loadError}
      />

      <KindReviewNotice onChanged={() => void load()} />

      {rows !== null && (rows.length > 0 || purposeActive) && (
        <ListFilterBar
          search={{ value: query, onChange: setQuery, placeholder: t("roadtrips:list.search") }}
          extraActiveCount={vehicle === "" ? 0 : 1}
          extra={
            vehiclesInUse.length > 1 ? (
              <FilterField label={t("roadtrips:vehicleLabel")}>
                <select
                  value={vehicle}
                  onChange={(e) => setVehicle(e.target.value as StoredRoadtripVehicle | "")}
                  className={PANEL_SELECT_CLASS}
                >
                  <option value="">{t("roadtrips:list.allVehicles")}</option>
                  {vehiclesInUse.map((v) => (
                    <option key={v} value={v}>
                      {t(`roadtrips:vehicle.${v}`)}
                    </option>
                  ))}
                </select>
              </FilterField>
            ) : undefined
          }
          hasActiveFilter={query.length > 0 || vehicle !== ""}
          onReset={resetFilters}
          resultLabel={t("common:filters.matching", { count: shown.length })}
        />
      )}

      {rows === null && !loadError && <SkeletonTable rows={4} />}

      {loadError && (
        <ListLoadFailed
          title={t("roadtrips:loadError")}
          onRetry={() => void load()}
          log={loadLog}
        />
      )}

      {rows !== null && rows.length === 0 && !purposeActive && (
        <EmptyState
          icon={<Icon name="caravan" size={24} />}
          title={t("roadtrips:list.emptyTitle")}
          description={t("roadtrips:empty")}
          action={
            <Button variant="primary" onClick={() => setCreating(true)}>
              {t("roadtrips:list.emptyCta")}
            </Button>
          }
        />
      )}

      {/* Filtered to nothing: the way out is the reset — a filter set and
          forgotten must not read as "no roadtrips" (forgejo#250). */}
      {rows !== null && (rows.length > 0 || purposeActive) && shown.length === 0 && (
        <ListEmptyState
          filtered
          emptyTitle={t("roadtrips:list.emptyTitle")}
          emptyHint={t("roadtrips:empty")}
          onReset={resetFilters}
        />
      )}

      {shown.length > 0 && (
        <div className="flex flex-col" style={{ gap: "var(--ts-space-xl)" }}>
          {groups.underway.length > 0 && (
            <Section label={t("roadtrips:list.sectionUnderway")}>
              {groups.underway.map((r) => (
                <UnderwayCard key={r.id} roadtrip={r} today={today} />
              ))}
            </Section>
          )}
          {groups.planned.length > 0 && (
            <Section label={t("roadtrips:list.sectionPlanned")}>{table(groups.planned)}</Section>
          )}
          {groups.years.map(({ year, rows: list }) => (
            <Section key={year} label={year}>
              {table(list)}
            </Section>
          ))}
          {groups.undated.length > 0 && (
            <Section label={t("roadtrips:list.sectionUndated")}>{table(groups.undated)}</Section>
          )}
        </div>
      )}

      <NewRoadtripDialog
        open={creating}
        onClose={() => setCreating(false)}
        onReload={() => void load()}
        // Straight to the new roadtrip, first station open: an empty
        // roadtrip has nothing to show, and its first station is next. Through
        // `navigateAfterSave`, because the dialog's unsaved-input guard may
        // still hold a history entry that a plain `navigate` would race.
        onCreated={(route) =>
          void navigateAfterSave(navigate, `/roadtrips/${route.id}?station=neu`)
        }
      />
    </AppShell>
  );
}
