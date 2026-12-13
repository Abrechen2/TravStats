/**
 * Flights Table Page
 *
 * Dedicated page for viewing all flights in a comprehensive table format
 */

import AppShell from "../components/ui/AppShell";
import { flightSummaryFiguresFromCounts } from "../lib/flights/flightSummaryFigures";
import { useState, useEffect, useMemo, useCallback } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { flightsApi, tripsApi } from "../lib/api";
import ListHeaderMenu from "../components/table/ListHeaderMenu";
import ListSummaryStrip from "../components/table/ListSummaryStrip";
import ListEmptyState from "../components/table/ListEmptyState";
import ListLoadFailed, { loadFailureLog } from "../components/table/ListLoadFailed";
import { DELETE_BUTTON_CLASS } from "../lib/deleteConfirm";
import { flightDeleteMessage } from "../lib/flights/flightDeleteMessage";
import { useDocumentCount } from "../hooks/useDocumentCount";
import { useFlightRecordingPoints } from "../hooks/useFlightRecordingPoints";
import { useColumnPrefs } from "../components/table/useColumnPrefs";
import type { Flight, FlightFacets, FlightInput, Trip } from "../types";
import SimplifiedFlightFormV2 from "../components/SimplifiedFlightFormV2";
import SpecialFlightModal from "../components/SpecialFlightModal";
import FlightEditModal from "../components/FlightEditModal";
import FlightRowActions from "../components/FlightRowActions";
import { buildDuplicateInput } from "../lib/flightDuplicate";
import {
  SPECIAL_TYPES,
  type SpecialTypeFilter,
} from "../components/specialFlights/specialTypeMeta";
import ConfirmModal from "../components/ui/ConfirmModal";
import { useToastStore } from "../store/toastStore";
import { getFlightDuration } from "../lib/flightDuration";
import { formatDurationWithEstimate } from "../lib/format";
import { useTranslation } from "../hooks/useTranslation";
import { logger } from "../lib/logger";
import { priceCellState } from "../lib/flightPriceCell";
import { FlightRow, FLIGHT_COLUMN_LAYOUT } from "../components/flightsTable/FlightRow";
import { FlightsFilterBar } from "../components/flightsTable/FlightsFilterBar";
import { LoyaltyFilterNotice, useLoyaltyListFilter } from "../components/Loyalty/LoyaltyListFilter";
import { Table, type TableColumn } from "../components/ui/Table";
import { formatAmount } from "../lib/units";
import { SkeletonTable } from "../components/SkeletonLoader";
import { useSortPrefs } from "../components/table/useSortPrefs";
import { useServerPagination } from "../components/table/useServerPagination";
import TablePagination from "../components/table/TablePagination";
import {
  FLIGHT_ALWAYS_VISIBLE,
  FLIGHT_COLUMN_IDS,
  FLIGHT_SORT_KEY_BY_COLUMN,
  flightColumnLabel,
  FLIGHT_STATUSES,
  type FlightStatusFilter,
} from "../components/flightsTable/flightColumns";
import { oneOfParam, stringParam, useQuerySearch, useQueryState } from "../hooks/useQueryState";
import { useUnconfirmedFilter } from "../components/flightsTable/useUnconfirmedFilter";
import { useScrollRestoreReady } from "../lib/navigation/scrollMemory";
import {
  buildFlightFilterQuery,
  buildFlightListQuery,
  flightFilterSignature,
  type FlightListFilterState,
} from "../lib/flights/flightListQuery";
import { useTableHints } from "../components/ui/useTableHints";
import LogbookTabs from "../components/table/LogbookTabs";
import FlightBulkBar from "../components/flightsTable/bulk/FlightBulkBar";
import SelectCheckbox from "../components/flightsTable/bulk/SelectCheckbox";
import { useFlightSelection } from "../components/flightsTable/bulk/useFlightSelection";
import Toggletip from "../components/ui/Toggletip";
import { isDayString } from "../lib/gapCalendar";
import { reportPageError } from "../store/pageErrorStore";

const STATUS_FILTER_PARAM = oneOfParam<FlightStatusFilter>(["all", ...FLIGHT_STATUSES]);
const SPECIAL_FILTER_PARAM = oneOfParam<SpecialTypeFilter>([
  "all",
  "standard",
  "special",
  ...SPECIAL_TYPES,
]);

export default function FlightsTablePage(): JSX.Element {
  const { t, i18n } = useTranslation([
    "flights",
    "common",
    "dashboard",
    "trips",
    "specialFlights",
    "settings",
  ]);
  const tableHints = useTableHints();
  const [flights, setFlights] = useState<Flight[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [facets, setFacets] = useState<FlightFacets | null>(null);
  const [trips, setTrips] = useState<Trip[]>([]);
  // List state in the URL (2026-11-23): Back from a flight, a reload and a
  // shared link reopen the logbook as it was left.
  const [tripFilter, setTripFilter] = useQueryState<"all" | "with" | "without" | string>(
    "trip",
    "all",
    stringParam
  );
  const [specialFilter, setSpecialFilter] = useQueryState<SpecialTypeFilter>(
    "special",
    "all",
    SPECIAL_FILTER_PARAM
  );
  const [unconfirmed, setUnconfirmed] = useUnconfirmedFilter();
  // Every filter, the sort and the page are decided by the SERVER now, and
  // the option lists and the summary figures come from /flights/facets.
  // They were all decided here, over a list this page fetched in full — a
  // `limit=500` loop until the account was exhausted, on every load, so that
  // a dropdown could count years (measured 2026-09-20). A page cannot be a
  // page while the thing that decides its contents runs after the fetch.
  const [search, setSearch, debouncedSearch] = useQuerySearch();
  const [statusFilter, setStatusFilter] = useQueryState<FlightStatusFilter>(
    "status",
    "all",
    STATUS_FILTER_PARAM
  );
  // A loyalty link (`?membership=…&year=…`) opens the logbook on one card's
  // flights; its `year` IS the ordinary year filter's parameter.
  const loyaltyFilter = useLoyaltyListFilter();
  const [yearFilter, setYearFilter] = useQueryState("year", "all", stringParam);
  const [monthFilter, setMonthFilter] = useQueryState("month", "all", stringParam);
  const [airlineFilter, setAirlineFilter] = useQueryState("airline", "all", stringParam);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [loadFailure, setLoadFailure] = useState<string | null>(null);
  const [editingFlight, setEditingFlight] = useState<Flight | null>(null);
  const [editingSpecialFlight, setEditingSpecialFlight] = useState<Flight | null>(null);
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [flightToDelete, setFlightToDelete] = useState<Flight | null>(null);
  const [deleting, setDeleting] = useState(false);
  /** Its documents are detached from it (kept, unfiled) — counted only while the question is open. */
  const deleteDocumentCount = useDocumentCount(
    deleteConfirmOpen && flightToDelete ? { type: "flight", id: flightToDelete.id } : null
  );
  /** The phone's recording goes with the flight too (review M8). */
  const deleteRecordingPoints = useFlightRecordingPoints(
    deleteConfirmOpen && flightToDelete ? flightToDelete.id : null
  );
  // Newest first everywhere, and the choice survives a reload — the
  // column choice already did (useColumnPrefs), the sort never had.
  const { sortBy, sortOrder, setSort } = useSortPrefs("flights-list", "departureTime", "desc", [
    "departureTime",
    "airline",
    "status",
    "duration",
  ] as const);
  const flightColumnPrefs = useColumnPrefs("flights-list", FLIGHT_ALWAYS_VISIBLE);
  const [showAddFlight, setShowAddFlight] = useState(false);
  /** A day the add dialog opens on (`?addFrom=`, from the gap calendar). */
  const [addFrom, setAddFrom] = useState<string | undefined>(undefined);
  /** An explicit selection for the bulk edit of trip, tags and companions (forgejo#217). */
  const selection = useFlightSelection();
  const refreshSelection = selection.refresh;
  const [showSpecialModal, setShowSpecialModal] = useState(false);
  const addToast = useToastStore((state) => state.addToast);

  // `?import=email` — kept for old bookmarks. It simply opens the add dialog:
  // the drop zone is its first route now, so there is no separate email view
  // left to jump to. The param is stripped so a reload does not reopen it.
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  useEffect(() => {
    const from = searchParams.get("addFrom");
    if (from === null) return;
    // A date that is not one is dropped, the dialog still opens on today.
    setAddFrom(isDayString(from) ? from : undefined);
    setShowAddFlight(true);
    const next = new URLSearchParams(searchParams);
    next.delete("addFrom");
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  useEffect(() => {
    if (searchParams.get("import") !== "email") return;
    setShowAddFlight(true);
    const next = new URLSearchParams(searchParams);
    next.delete("import");
    setSearchParams(next, { replace: true });
  }, [searchParams, setSearchParams]);

  const closeAddFlight = (): void => {
    setShowAddFlight(false);
    setAddFrom(undefined);
  };

  useEffect(() => {
    const loadTrips = async (): Promise<void> => {
      try {
        const data = await tripsApi.getAll();
        setTrips(data);
      } catch (err) {
        logger.warn({ err }, "Failed to load trips");
      }
    };
    void loadTrips();
  }, []);

  /** Bumped after a create, edit, duplicate or delete — the only reason to
   *  ask the server for the same page and the same counts twice. */
  const [reloadToken, setReloadToken] = useState(0);
  const reload = useCallback((): void => setReloadToken((n) => n + 1), []);

  /**
   * The row opens the flight's PAGE now, like a cruise row and a lodging row
   * always did. It used to open the edit form, which was the only way to read
   * the ~50 fields the table has no column for — reading meant entering an
   * editable state. The edit icon still goes straight to the form.
   */
  const openFlight = (f: Flight): void => {
    navigate(`/flights/${f.id}`);
  };

  /** "LH2462 MUC → CPH" — enough to recognise the row you clicked. */
  const flightLabel = (f: Flight): string => {
    const route = [f.depIata, f.arrIata].filter(Boolean).join(" → ");
    return [f.flightNumber, route].filter(Boolean).join(" ") || t("common:labels.unknown");
  };

  const handleDeleteClick = (id: string) => {
    setFlightToDelete(flights.find((f) => f.id === id) ?? null);
    setDeleteConfirmOpen(true);
  };

  const handleDelete = async () => {
    if (!flightToDelete || deleting) return;

    setDeleting(true);
    try {
      await flightsApi.delete(flightToDelete.id);
      addToast("success", t("flights:table.toast.deleted"));
      setDeleteConfirmOpen(false);
      setFlightToDelete(null);
      reload();
    } catch (error) {
      logger.error("Failed to delete flight:", error);
      reportPageError(t("dashboard:errors.deleteFlight"));
      setDeleteConfirmOpen(false);
      setFlightToDelete(null);
    } finally {
      setDeleting(false);
    }
  };

  const handleDuplicate = async (flight: Flight, mode: "return" | "same") => {
    const input = buildDuplicateInput(flight, mode);
    try {
      const created = await flightsApi.create(input, { force: true });
      addToast("success", t("flights:table.toast.duplicated"));
      reload();
      setEditingFlight(created);
    } catch (error) {
      logger.error("Failed to duplicate flight:", error);
      reportPageError(t("flights:table.toast.duplicateFailed"));
    }
  };

  // Stores the update; the dialog closes itself once the trip assignment that
  // follows has gone through (FlightEditModal), and `reload` runs after both.
  const handleUpdate = async (id: string, updates: Partial<FlightInput>) => {
    try {
      await flightsApi.update(id, updates);
      addToast("success", t("flights:table.toast.updated"));
    } catch (error) {
      logger.error("Failed to update flight:", error);
      reportPageError(t("dashboard:errors.updateFlight"));
      throw error;
    }
  };

  const handleAddFlight = async (
    flight: FlightInput,
    opts: { force?: boolean; merge?: boolean; hasMoreFlights?: boolean } = {}
  ): Promise<Flight> => {
    try {
      const result = (await flightsApi.create(flight, {
        force: opts.force,
        merge: opts.merge,
      })) as Flight & { mergedFields?: string[] };
      if (opts.merge && result.mergedFields && result.mergedFields.length > 0) {
        addToast(
          "success",
          t("flights:form.duplicate.mergedToast", { count: result.mergedFields.length })
        );
      } else {
        // handleAddFlight always CREATES. Reporting "updated" told the user
        // they had edited an existing record (Forgejo #11). The merge branch
        // above keeps its own wording because a merge really did change a row.
        addToast("success", t("flights:table.toast.created"));
      }
      if (!opts.hasMoreFlights) {
        setShowAddFlight(false);
      }
      reload();
      // The created flight flows back so the form can run its post-create
      // trip assignment (#199).
      return result;
    } catch (error) {
      logger.error("Failed to add flight:", error);
      throw error;
    }
  };

  const tripMap = useMemo(() => new Map(trips.map((t) => [t.id, t])), [trips]);

  const handleSort = (column: typeof sortBy) => {
    setSort(column, sortBy === column ? (sortOrder === "asc" ? "desc" : "asc") : "desc");
  };

  /**
   * The visible columns, in order, with their narrow places and their sort
   * headers. One list feeds the head and every row, so a cell can no longer
   * land under the wrong column — which is what the two separate
   * `isVisible` filters, one in the head and one in the body, made possible.
   */
  const visibleColumns = useMemo<TableColumn[]>(
    () =>
      FLIGHT_COLUMN_IDS.filter((id) => flightColumnPrefs.isVisible(id)).map((id) => {
        const layout = FLIGHT_COLUMN_LAYOUT[id];
        const label = flightColumnLabel(t, id);
        const sortKey = FLIGHT_SORT_KEY_BY_COLUMN[id];
        return {
          key: id,
          min: layout.min,
          grow: layout.grow,
          priority: layout.priority,
          align: layout.align,
          mono: layout.mono,
          onNarrow: layout.onNarrow,
          label,
          sort:
            sortKey === undefined
              ? undefined
              : {
                  active: sortBy === sortKey,
                  order: sortOrder,
                  onSort: (): void => handleSort(sortKey),
                  ariaLabel: t("flights:table.sortBy", { col: label }),
                },
        };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- handleSort reads sortBy/sortOrder, which are listed, and a stable store setter
    [flightColumnPrefs, t, sortBy, sortOrder]
  );

  /**
   * The filter bar's answers as ONE value, so the query, the effect
   * dependencies and the pager's reset key cannot drift apart.
   */
  const filterState = useMemo<FlightListFilterState>(
    () => ({
      // Debounced: the search used to filter rows already in the browser, so
      // typing cost nothing. As a query parameter, "Lufthansa" is nine
      // requests without this, eight for a prefix nobody wanted to see.
      search: debouncedSearch,
      status: statusFilter,
      year: yearFilter,
      month: monthFilter,
      airline: airlineFilter,
      trip: tripFilter,
      special: specialFilter,
      unconfirmed,
      membershipId: loyaltyFilter.membershipId,
    }),
    [
      loyaltyFilter.membershipId,
      debouncedSearch,
      statusFilter,
      yearFilter,
      monthFilter,
      airlineFilter,
      tripFilter,
      specialFilter,
      unconfirmed,
    ]
  );
  const filterSignature = useMemo(() => flightFilterSignature(filterState), [filterState]);

  const pagination = useServerPagination(total, "flights-list", filterSignature);
  useScrollRestoreReady(!loading);
  const { limit, offset } = pagination;

  useEffect(() => {
    let cancelled = false;
    const load = async (): Promise<void> => {
      try {
        setLoading(true);
        setLoadError(false);
        const data = await flightsApi.getAll(
          buildFlightListQuery(filterState, { sortBy, sortOrder }, { limit, offset })
        );
        if (cancelled) return;
        setFlights(data.flights);
        setTotal(data.total);
        // A reload after a bulk edit: the chosen rows read their new values.
        refreshSelection(data.flights);
      } catch (error) {
        if (cancelled) return;
        // Logged only, until 2.7: a network failure left an empty table that
        // looked exactly like an account with no flights.
        logger.error("Failed to load flights:", error);
        setLoadError(true);
        setLoadFailure(loadFailureLog(error));
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [filterState, sortBy, sortOrder, limit, offset, reloadToken, refreshSelection]);

  // The option lists and the summary figures. Separate from the page fetch on
  // purpose: paging and re-sorting do not change a single one of these
  // numbers, and asking again would make every page turn cost two queries
  // over the whole filtered set.
  useEffect(() => {
    let cancelled = false;
    const load = async (): Promise<void> => {
      try {
        const data = await flightsApi.getFacets(buildFlightFilterQuery(filterState));
        if (!cancelled) setFacets(data);
      } catch (error) {
        // The table still works without them; the strip and the dropdowns go
        // quiet rather than showing counts nobody measured.
        logger.error("Failed to load flight facets:", error);
        if (!cancelled) setFacets(null);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [filterState, reloadToken]);

  /** Counted by the database under every OTHER filter, so picking a carrier
   *  no longer leaves the carrier list holding only that carrier. */
  const availableYears = useMemo(() => (facets?.years ?? []).map((y) => y.value), [facets]);
  const yearCounts = useMemo(
    () => Object.fromEntries((facets?.years ?? []).map((y) => [y.value, y.count])),
    [facets]
  );
  const availableAirlines = useMemo(
    () => (facets?.airlines ?? []).map((a) => ({ name: a.value, count: a.count })),
    [facets]
  );

  /** The rule, the note and the reasons live in `lib/flights/flightSummaryFigures`. */
  const summaryFigures = useMemo(
    () =>
      facets === null
        ? []
        : flightSummaryFiguresFromCounts(facets.summary, {
            flights: (count) => t("common:summary.flights", { count }),
            airlines: (count) => t("common:summary.airlines", { count }),
            airports: (count) => t("common:summary.airports", { count }),
            withoutAirline: (count) => t("common:summary.withoutAirline", { count }),
          }),
    [facets, t]
  );

  const resetFilters = (): void => {
    setSearch("");
    setStatusFilter("all");
    setYearFilter("all");
    setMonthFilter("all");
    setAirlineFilter("all");
    setTripFilter("all");
    setSpecialFilter("all");
    setUnconfirmed(false);
    loyaltyFilter.clear();
  };

  // Month, airline, trip and special type are the four this domain owns.
  const extraActiveCount =
    (monthFilter === "all" ? 0 : 1) +
    (airlineFilter === "all" ? 0 : 1) +
    (tripFilter === "all" ? 0 : 1) +
    (specialFilter === "all" ? 0 : 1) +
    (unconfirmed ? 1 : 0) +
    (loyaltyFilter.membershipId === null ? 0 : 1);
  const hasActiveFilter =
    search.length > 0 || statusFilter !== "all" || yearFilter !== "all" || extraActiveCount > 0;

  const formatFlightDurationCell = (flight: Flight) => {
    const d = getFlightDuration(flight);
    return formatDurationWithEstimate(d?.minutes ?? null, d?.estimated ?? false);
  };

  const sortLabels: Record<typeof sortBy, string> = {
    departureTime: t("flights:table.sort.departure"),
    airline: t("flights:table.sort.airline"),
    status: t("flights:table.sort.status"),
    duration: t("flights:table.sort.duration"),
  };

  return (
    <AppShell>
      <LogbookTabs />
      <div className="w-full">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <h1 className="t-screen-title">{t("dashboard:flightsTitle")}</h1>
          {/* flex-wrap like every other logbook: three buttons are 404px, and
              without it they pushed a 360px phone's page sideways (forgejo#88). */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              className="btn-primary flex items-center gap-2 whitespace-nowrap"
              onClick={() => setShowAddFlight(true)}
            >
              <span>+</span>
              <span>{t("dashboard:addFlight")}</span>
            </button>
            <ListHeaderMenu
              selection={selection}
              columns={FLIGHT_COLUMN_IDS.map((id) => ({
                id,
                // Two ids whose label keys don't match their column id: the
                // duration header says "Flugzeit", the trip column borrows
                // the trips tab title.
                label:
                  id === "trip"
                    ? t("trips:tab")
                    : id === "duration"
                      ? t("flights:table.flightTime")
                      : t(`flights:table.${id}`),
                always: (FLIGHT_ALWAYS_VISIBLE as readonly string[]).includes(id),
              }))}
              prefs={flightColumnPrefs}
            />
          </div>
        </div>

        <ListSummaryStrip
          purposeDomain="flight"
          figures={summaryFigures}
          filtered={hasActiveFilter}
          filteredLabel={t("common:filters.filtered")}
          unknown={loading || loadError}
        />

        <p className="mb-4 text-xs text-(--text-muted)">
          {t("flights:list.wholeListHint")}{" "}
          <Link
            to="/settings/daten#import"
            className="underline underline-offset-4 hover:text-(--text-primary)"
          >
            {t("settings:import.openHub")}
          </Link>
        </p>

        {loyaltyFilter.membershipId !== null && (
          <div className="mb-3">
            <LoyaltyFilterNotice
              membershipId={loyaltyFilter.membershipId}
              onClear={loyaltyFilter.clear}
            />
          </div>
        )}

        <FlightBulkBar
          selection={selection}
          pageFlights={flights}
          // The count and the rows both come from the filter the list shows.
          matching={{
            total,
            resolve: () => flightsApi.getEvery(buildFlightFilterQuery(filterState)),
          }}
          trips={trips}
          labelOf={(id) => {
            const f = selection.selected.get(id) ?? flights.find((x) => x.id === id);
            return f ? flightLabel(f) : id;
          }}
          onApplied={reload}
        />

        <FlightsFilterBar
          search={search}
          onSearchChange={setSearch}
          statusFilter={statusFilter}
          onStatusChange={setStatusFilter}
          yearFilter={yearFilter}
          onYearChange={setYearFilter}
          availableYears={availableYears}
          yearCounts={yearCounts}
          monthFilter={monthFilter}
          onMonthChange={setMonthFilter}
          airlineFilter={airlineFilter}
          onAirlineChange={setAirlineFilter}
          availableAirlines={availableAirlines}
          tripFilter={tripFilter}
          onTripChange={setTripFilter}
          trips={trips}
          specialFilter={specialFilter}
          onSpecialChange={setSpecialFilter}
          unconfirmed={{ value: unconfirmed, set: setUnconfirmed }}
          extraActiveCount={extraActiveCount}
          hasActiveFilter={hasActiveFilter}
          onReset={resetFilters}
          loading={loading}
          loadError={loadError}
          resultCount={total}
        />

        {loadError ? (
          // A failed read with a way forward (forgejo#247) — it was a red
          // sentence with nothing to press, so the only retry was a reload of
          // the whole page.
          <ListLoadFailed title={t("flights:table.loadError")} onRetry={reload} log={loadFailure} />
        ) : (
          <>
            {!loading && flights.length > 0 && (
              <TablePagination {...pagination} allowAll={false} placement="top" />
            )}
            {/* The skeleton only before the first rows: a reload after an edit
                keeps them, so the page does not collapse to the top. */}
            {loading && flights.length === 0 ? (
              <SkeletonTable rows={10} />
            ) : flights.length === 0 ? (
              <div
                className="overflow-hidden rounded-lg"
                style={{ border: "1px solid var(--color-border)" }}
              >
                <ListEmptyState
                  filtered={hasActiveFilter}
                  emptyTitle={t("flights:table.noFlights")}
                  emptyHint={t("flights:table.noFlightsHint")}
                  onReset={resetFilters}
                  action={{
                    label: t("dashboard:addFlight"),
                    onClick: () => setShowAddFlight(true),
                  }}
                />
              </div>
            ) : (
              <Table columns={visibleColumns} label={t("flights:table.title")} {...tableHints}>
                {flights.map((flight) => (
                  <FlightRow
                    key={flight.id}
                    flight={flight}
                    trip={flight.tripId ? tripMap.get(flight.tripId) : undefined}
                    columns={visibleColumns}
                    language={i18n.language}
                    durationText={formatFlightDurationCell(flight)}
                    onOpen={() => openFlight(flight)}
                    cells={{
                      flightNumber: flight.flightNumber || t("common:labels.notAvailable"),
                      duration: formatFlightDurationCell(flight),
                      aircraft: flight.aircraft || t("common:labels.notAvailable"),
                      price:
                        priceCellState(flight) === "amount" ? (
                          formatAmount(flight.price!, flight.currency, {
                            language: i18n.language,
                          })
                        ) : priceCellState(flight) === "package" ? (
                          <Toggletip content={t("flights:price.packageHint")}>
                            {t("flights:price.package")}
                          </Toggletip>
                        ) : (
                          t("common:labels.notAvailable")
                        ),
                    }}
                    actions={
                      <>
                        {selection.selecting && (
                          <SelectCheckbox
                            checked={selection.isSelected(flight.id)}
                            label={t("flights:bulk.selectOne", { name: flightLabel(flight) })}
                            onToggle={() => selection.toggle(flight)}
                          />
                        )}
                        <FlightRowActions
                          flight={flight}
                          onEdit={(f) => {
                            // Special flights → SpecialFlightModal so the user
                            // edits eclipse coords / parabolas / etc. through the
                            // same UI that created them, not the generic edit
                            // modal (which hides those fields entirely).
                            if (f.specialType) {
                              setEditingSpecialFlight(f);
                            } else {
                              setEditingFlight(f);
                            }
                          }}
                          onDuplicate={(f, mode) => void handleDuplicate(f, mode)}
                          onDelete={handleDeleteClick}
                        />
                      </>
                    }
                  />
                ))}
              </Table>
            )}
            {/* `allowAll` is off: over a network "Alle" would promise a
                row count nobody has checked — see `useServerPagination`. */}
            {!loading && flights.length > 0 && <TablePagination {...pagination} allowAll={false} />}
            {/* Footer */}
            {!loading && flights.length > 0 && (
              <p className="mt-2 px-1 text-right text-xs text-(--text-muted)">
                {t("flights:table.footer.sortedBy", {
                  label: sortLabels[sortBy],
                  direction:
                    sortOrder === "asc" ? t("common:sort.ascending") : t("common:sort.descending"),
                })}
              </p>
            )}
          </>
        )}
      </div>

      {/* Edit Modal */}
      {editingFlight && (
        <FlightEditModal
          flight={editingFlight}
          isOpen={!!editingFlight}
          onClose={() => setEditingFlight(null)}
          onSave={handleUpdate}
          onAfterSave={reload}
        />
      )}

      {/* Add Flight Modal */}
      {showAddFlight && (
        <SimplifiedFlightFormV2
          initialDate={addFrom}
          onSubmit={handleAddFlight}
          onCancel={closeAddFlight}
          onReload={reload}
          onPickSpecialFlight={() => {
            closeAddFlight();
            setShowSpecialModal(true);
          }}
        />
      )}

      {/* Special Flight Modal — create (showSpecialModal) OR edit (editingSpecialFlight) */}
      <SpecialFlightModal
        isOpen={showSpecialModal || !!editingSpecialFlight}
        flight={editingSpecialFlight}
        onReload={editingSpecialFlight ? undefined : reload}
        onClose={() => {
          setShowSpecialModal(false);
          setEditingSpecialFlight(null);
        }}
        onSaved={() => {
          // This one modal serves both create and edit, so the message has
          // to be read off which one is open — BEFORE the state is cleared,
          // or it always reports a create (Forgejo #11).
          const wasEdit = !!editingSpecialFlight;
          setShowSpecialModal(false);
          setEditingSpecialFlight(null);
          addToast(
            "success",
            t(wasEdit ? "flights:table.toast.updated" : "flights:table.toast.created")
          );
          reload();
        }}
      />

      {/* Delete Confirmation Modal */}
      <ConfirmModal
        isOpen={deleteConfirmOpen}
        onClose={() => {
          setDeleteConfirmOpen(false);
          setFlightToDelete(null);
        }}
        onConfirm={handleDelete}
        isLoading={deleting}
        title={t("flights:table.deleteConfirm.title")}
        // Names the flight ("Diesen Flug" was wrong in a list, where the row
        // you clicked may not be the row you meant), the documents that go
        // with it and what stays, by name (forgejo#250).
        message={
          flightToDelete
            ? flightDeleteMessage(
                t,
                {
                  name: flightLabel(flightToDelete),
                  tripName: flightToDelete.tripId
                    ? (tripMap.get(flightToDelete.tripId)?.name ?? flightToDelete.trip?.name ?? "")
                    : null,
                  booking: flightToDelete.bookingId
                    ? { pnr: flightToDelete.bookingReference ?? null, otherFlights: null }
                    : null,
                  recordingPoints: deleteRecordingPoints,
                },
                deleteDocumentCount
              )
            : ""
        }
        confirmText={t("flights:table.deleteConfirm.confirm")}
        cancelText={t("flights:table.deleteConfirm.cancel")}
        confirmButtonClass={DELETE_BUTTON_CLASS}
      />
    </AppShell>
  );
}
