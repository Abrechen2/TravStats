import YearPicker from "../ui/YearPicker";
import Chip from "../ui/Chip";
import { Icon } from "../ui/Icon";
import { SearchInput } from "../ui/SearchInput";
import { useEffect, useRef, useState } from "react";
import type { JSX, ReactNode } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { usePurposeFilterState } from "../../lib/purposeFilter";
import PurposeFilterControl from "../purpose/PurposeFilterControl";

/**
 * The filter bar above a domain list — one shape for flights, cruises and
 * lodging.
 *
 * The three had drifted into three different answers to the same question.
 * Cruises and lodging each drew their own row of selects, similar but not
 * identical; flights put EVERYTHING (year, status, airlines) behind a popover
 * built for the map, and then hung two rows of chips above the table for trips
 * and special flights — so the flights list was the one place where a filter
 * was a pill rather than a control, and where "which year" took two clicks
 * more than next door.
 *
 * The split the owner asked for: search, status and year stay OPEN, because
 * every domain has them and they are what people reach for. Everything a
 * single domain owns — airlines, months, lodging type, country, special-flight
 * type — sits behind one "Filter" button that carries a count, so the bar
 * stays the same width whatever domain you are standing in.
 */

export interface SelectFilterConfig {
  /** Accessible name; the control shows the selected value, not this. */
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** The "no restriction" entry, always first. */
  allLabel: string;
  options: ReadonlyArray<{ value: string; label: string; count?: number }>;
  /** Caption under a year in the year grid, e.g. "12 Flüge"; only used by the year filter. */
  formatCount?: (count: number) => string;
}

interface Props {
  showPurpose?: boolean;
  search: { value: string; onChange: (value: string) => void; placeholder: string };
  status?: SelectFilterConfig;
  year?: SelectFilterConfig;
  /** Domain-specific controls, rendered inside the "Filter" panel. */
  extra?: ReactNode;
  /** How many domain-specific filters are set — drives the button's badge. */
  extraActiveCount?: number;
  hasActiveFilter: boolean;
  onReset: () => void;
  /** Right-hand side, usually "N von M". */
  resultLabel: string;
}

/** The longest search the flights list's `q` parameter accepts. */
export const SEARCH_MAX_LENGTH = 100;

const CONTROL_CLASS =
  "rounded-md border border-[var(--color-border)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)]";

function FilterSelect({ config }: { config: SelectFilterConfig }): JSX.Element {
  return (
    <select
      value={config.value}
      onChange={(e): void => config.onChange(e.target.value)}
      aria-label={config.label}
      className={CONTROL_CLASS}
    >
      <option value="all">{config.allLabel}</option>
      {config.options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

/** The year filter: the shared year pill over the same string-valued config. */
function YearFilter({ config }: { config: SelectFilterConfig }): JSX.Element {
  const years = config.options.map((o) => ({ year: Number.parseInt(o.value, 10), count: o.count }));
  return (
    <YearPicker
      years={years.filter((y) => Number.isFinite(y.year))}
      value={config.value === "all" ? "all" : Number.parseInt(config.value, 10)}
      onChange={(v): void => config.onChange(v === "all" ? "all" : String(v))}
      label={config.label}
      formatCount={config.formatCount}
    />
  );
}

export default function ListFilterBar({
  search,
  showPurpose = true,
  status,
  year,
  extra,
  extraActiveCount = 0,
  hasActiveFilter,
  onReset,
  resultLabel,
}: Props): JSX.Element {
  const { t } = useTranslation(["common"]);
  // The purpose ("Zweck") is a filter of every list like the others: it sits in this bar, counts for
  // "Filter zurücksetzen" and lives in the URL next to the page's own parameters.
  const purpose = usePurposeFilterState();
  const reset = (): void => {
    onReset();
    if (purpose.active) purpose.clear();
  };
  const [open, setOpen] = useState<boolean>(false);
  const panelRef = useRef<HTMLDivElement>(null);

  // Click outside and Escape both close it. The map filter panel handled only
  // the click, so the keyboard left it standing open over the table.
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent): void => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    // A row under the page title (round 4), no longer a sticky tinted panel
    // above it: the title and the main action came first in the export, and
    // the translucent panel was one of the last hard-coded dark colours.
    <div className="mb-4">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="flex flex-1 flex-wrap items-center gap-2">
          {/* Capped at what the server accepts (`q` in flightQuerySchema).
              Without it a pasted paragraph is a 400, and a 400 on a list
              request draws the red "could not be loaded" banner over a table
              that is perfectly fine — the user sees a broken page where they
              meant to type a search. The client-side truncation in
              `buildFlightFilterQuery` is the real guard; this one stops the
              box accepting characters it will silently drop. */}
          <SearchInput
            label={search.placeholder}
            value={search.value}
            onChange={search.onChange}
            placeholder={search.placeholder}
            maxLength={SEARCH_MAX_LENGTH}
          />
          {/* On a phone the controls share ONE row that scrolls sideways; they
              used to wrap into two, pushing the first entry further down
              (beta audit B10). From md they sit inline as before. */}
          <div className="flex w-full min-w-0 items-center gap-2 md:contents">
            <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto scrollbar-none md:contents">
              {status && <FilterSelect config={status} />}
              {year && <YearFilter config={year} />}
            </div>
            {/* Outside the scrolling part: an overflow container clips the
                panel this button opens. */}

            {/* Outside the scrolling part too: its panel is a popover. */}
            {(showPurpose || purpose.active) && <PurposeFilterControl />}

            {extra && (
              <div className="relative" ref={panelRef}>
                <button
                  type="button"
                  onClick={(): void => setOpen((v) => !v)}
                  aria-expanded={open}
                  aria-haspopup="dialog"
                  data-testid="list-filter-more"
                  className={`inline-flex items-center gap-2 ${CONTROL_CLASS} ${
                    extraActiveCount > 0 ? "border-[var(--accent)]" : ""
                  }`}
                >
                  <Icon name="filter" size={16} />
                  <span>{t("common:filters.more")}</span>
                  {extraActiveCount > 0 && (
                    <Chip testId="list-filter-badge" tone="accent" size="sm">
                      {extraActiveCount}
                    </Chip>
                  )}
                </button>

                {open && (
                  <div
                    role="dialog"
                    aria-label={t("common:filters.more")}
                    className="absolute right-0 z-50 mt-2 w-72 max-w-[calc(100vw-4rem)] rounded-lg p-4 shadow-xl md:left-0 md:right-auto"
                    style={{
                      background: "var(--bg-surface)",
                      border: "1px solid var(--color-border)",
                    }}
                  >
                    <div className="flex flex-col gap-4">{extra}</div>
                  </div>
                )}
              </div>
            )}

            {(hasActiveFilter || purpose.active) && (
              <button
                type="button"
                onClick={reset}
                className="shrink-0 whitespace-nowrap rounded-md border border-[var(--color-border)] px-3 py-2 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              >
                {t("common:filters.reset")}
              </button>
            )}
          </div>
        </div>
        <div className="text-xs text-[var(--text-muted)]">{resultLabel}</div>
      </div>
    </div>
  );
}

/** One labelled control inside the "Filter" panel, so they all line up. */
export function FilterField({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs uppercase tracking-wider text-[var(--text-muted)]">{label}</span>
      {children}
    </label>
  );
}

/** The select styling used inside the panel — full width, unlike the bar. */
export const PANEL_SELECT_CLASS = `w-full ${CONTROL_CLASS}`;
