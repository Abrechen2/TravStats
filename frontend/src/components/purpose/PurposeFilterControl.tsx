import { useEffect, useRef, useState, type JSX } from "react";
import { useInRouterContext, useLocation } from "react-router-dom";
import { useQuerySetter } from "../../hooks/useQueryState";
import { useTranslation } from "../../hooks/useTranslation";
import { purposeApi } from "../../lib/api/purpose";
import { logger } from "../../lib/logger";
import { describePurpose } from "../../lib/purposeDisplay";
import {
  PURPOSE_FILTER_PARAM,
  PURPOSE_FILTER_UNKNOWN,
  MAX_PURPOSE_VALUES,
  joinPurposeFilter,
  pageTakesPurposeFilter,
  purposeFilterValuesOf,
} from "../../lib/purposeFilter";
import Chip from "../ui/Chip";
import { Icon } from "../ui/Icon";
import { usePurposeCatalogue } from "../../store/purposeCatalogueStore";
import { PURPOSES, PURPOSE_DOMAINS, type PurposeDomain } from "../../shared/purpose";

/** Same look as the other controls of `ListFilterBar` (status select, "Filter" button). */
const BAR_CONTROL_CLASS =
  "inline-flex items-center gap-2 rounded-md border bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)] pointer-coarse:min-h-(--ts-size-touch-min)";

/** The page's domain, whose counts the options show; null on the trips list and "Alle". */
const PATH_DOMAIN: [string, PurposeDomain][] = [
  ["/flights", "flight"],
  ["/rail", "rail"],
  ["/lodging", "lodging"],
  ["/bus", "bus"],
  ["/ferry", "ferry"],
  ["/rentals", "rental"],
  ["/cruises", "cruise"],
  ["/places", "poi"],
  ["/tours", "tour"],
  ["/roadtrips", "roadtrip"],
];

function domainOf(pathname: string): PurposeDomain | null {
  const tab = /^\/dashboard\/([a-z]+)/.exec(pathname)?.[1];
  if (tab && (PURPOSE_DOMAINS as readonly string[]).includes(tab)) return tab as PurposeDomain;
  return PATH_DOMAIN.find(([p]) => pathname === p || pathname.startsWith(`${p}/`))?.[1] ?? null;
}

/**
 * "Zweck": narrows the page to one or several purposes — built-in, the user's own, a whole kind, or
 * "nicht festgelegt". It is a filter like the others of a list: one control in the list's filter bar
 * (`menu`), or its chips laid out in a panel of their own (`inline`, the dashboard's filter panel).
 * Chips toggle; "Alle" clears. The choice goes into the URL (`?purpose=a,b`), which the router reads
 * for every entry request of the page. Each chip names how many entries carry it (the page's
 * domain, or all of them on the trips list and the "Alle" dashboard). Renders nothing on a page that
 * takes no filter.
 */
export default function PurposeFilterControl(props: {
  variant?: "menu" | "inline";
}): JSX.Element | null {
  return useInRouterContext() ? <RoutedPurposeFilterControl {...props} /> : null;
}

function RoutedPurposeFilterControl({
  variant = "menu",
}: {
  variant?: "menu" | "inline";
}): JSX.Element | null {
  const { t, i18n } = useTranslation(["purpose"]);
  const location = useLocation();
  const writeQuery = useQuerySetter();
  const catalogue = usePurposeCatalogue();
  const [usage, setUsage] = useState<Record<string, number> | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const takes = pageTakesPurposeFilter(location.pathname);
  const domain = domainOf(location.pathname);
  const wantsCounts = takes && (variant === "inline" || open);

  useEffect(() => {
    if (!wantsCounts) return;
    let cancelled = false;
    void (async () => {
      try {
        const all = await purposeApi.usage();
        if (cancelled) return;
        const rows = domain ? [all[domain] ?? {}] : Object.values(all);
        const sum: Record<string, number> = {};
        for (const row of rows)
          for (const [k, n] of Object.entries(row ?? {})) sum[k] = (sum[k] ?? 0) + n;
        setUsage(sum);
        setFailed(false);
      } catch (error) {
        // The filter still works without its numbers; the console says why they are missing.
        logger.warn("purpose filter counts could not be loaded", error);
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [wantsCounts, domain]);

  // Click outside and Escape close the menu, as they do for the bar's "Filter" panel.
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent): void => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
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

  if (!takes) return null;
  const values = purposeFilterValuesOf(location);
  const lang = i18n.language ?? "de";
  const countOf = (key: string): string | undefined =>
    usage ? String(usage[key] ?? 0) : undefined;
  const kindCount = (kind: string): string | undefined => {
    if (!usage) return undefined;
    const keys = [
      ...catalogue.builtins.filter((b) => b.kind === kind).map((b) => b.key),
      ...catalogue.custom.filter((c) => c.kind === kind).map((c) => c.key),
    ];
    return String(keys.reduce((n, k) => n + (usage[k] ?? 0), 0));
  };
  // An archived purpose is offered only while something carries it, or while it is chosen.
  const custom = catalogue.custom.filter(
    (c) => !c.archived || values.includes(c.key) || (usage?.[c.key] ?? 0) > 0
  );

  const write = (next: string[]): void => {
    const joined = joinPurposeFilter(next);
    writeQuery((params) => {
      if (joined) params.set(PURPOSE_FILTER_PARAM, joined);
      else params.delete(PURPOSE_FILTER_PARAM);
    });
  };
  // The server takes at most MAX_PURPOSE_VALUES; past that a chip stays off instead of the whole
  // filter silently falling back to "Alle".
  const atLimit = values.length >= MAX_PURPOSE_VALUES;
  const toggle = (key: string): void => {
    if (values.includes(key)) write(values.filter((v) => v !== key));
    else if (!atLimit) write([...values, key]);
  };
  const full = (key: string): boolean => atLimit && !values.includes(key);

  const labelOf = (key: string): string => {
    if (key === PURPOSE_FILTER_UNKNOWN) return t("purpose:field.unknown");
    if ((PURPOSES as readonly string[]).includes(key)) return t(`purpose:filter.allOfKind.${key}`);
    return describePurpose(t, catalogue, key, lang)?.label ?? key;
  };

  const chips = (
    <div className="flex flex-col gap-3" data-testid="purpose-filter-options">
      <Chip active={values.length === 0} onClick={() => write([])}>
        {t("purpose:filter.all")}
      </Chip>
      {PURPOSES.map((kind) => (
        <div
          key={kind}
          role="group"
          aria-label={t(`purpose:kind.${kind}`)}
          className="flex flex-wrap gap-2"
        >
          <span className="t-caption w-full">{t(`purpose:kind.${kind}`)}</span>
          <Chip
            active={values.includes(kind)}
            disabled={full(kind)}
            onClick={() => toggle(kind)}
            meta={kindCount(kind)}
          >
            {t(`purpose:filter.allOfKind.${kind}`)}
          </Chip>
          {[
            ...catalogue.builtins.filter((b) => b.kind === kind).map((b) => b.key),
            ...custom.filter((c) => c.kind === kind).map((c) => c.key),
          ].map((key) => {
            const d = describePurpose(t, catalogue, key, lang);
            return d ? (
              <Chip
                key={key}
                active={values.includes(key)}
                disabled={full(key)}
                onClick={() => toggle(key)}
                meta={countOf(key)}
              >
                {d.label}
              </Chip>
            ) : null;
          })}
        </div>
      ))}
      <div className="flex flex-wrap gap-2">
        <Chip
          active={values.includes(PURPOSE_FILTER_UNKNOWN)}
          disabled={full(PURPOSE_FILTER_UNKNOWN)}
          onClick={() => toggle(PURPOSE_FILTER_UNKNOWN)}
          meta={countOf(PURPOSE_FILTER_UNKNOWN)}
        >
          {t("purpose:field.unknown")}
        </Chip>
      </div>
      {failed && <span role="status">{t("purpose:filter.countsFailed")}</span>}
    </div>
  );

  if (variant === "inline") {
    return (
      <div data-testid="purpose-filter" className="flex flex-col gap-2">
        <span className="t-caption">{t("purpose:filter.label")}</span>
        {chips}
      </div>
    );
  }

  const summary =
    values.length === 0
      ? t("purpose:filter.label")
      : `${t("purpose:filter.label")}: ${labelOf(values[0])}${values.length > 1 ? ` +${values.length - 1}` : ""}`;

  return (
    <div className="relative" ref={wrapRef} data-testid="purpose-filter">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="dialog"
        data-testid="purpose-filter-button"
        className={BAR_CONTROL_CLASS}
        style={{
          borderColor: values.length > 0 ? "var(--accent)" : "var(--color-border)",
        }}
      >
        <Icon name="filter" size={16} />
        <span>{summary}</span>
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={t("purpose:filter.label")}
          className="absolute left-0 z-50 mt-2 w-80 max-w-[calc(100vw-4rem)] rounded-lg p-4 shadow-xl"
          style={{ background: "var(--bg-surface)", border: "1px solid var(--color-border)" }}
        >
          {chips}
        </div>
      )}
    </div>
  );
}
