import type { JSX } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import { usePurposeFilterState } from "../../lib/purposeFilter";
import PurposeFilterControl from "../purpose/PurposeFilterControl";

/**
 * The filter bar of a page whose only filter is the purpose (the collections of places and a
 * collection's own page): the same control, and the same "Filter zurücksetzen", as `ListFilterBar`
 * — never a switch of its own above the list.
 */
export default function PurposeOnlyFilterBar(): JSX.Element {
  const { t } = useTranslation(["common"]);
  const purpose = usePurposeFilterState();
  return (
    <div className="mb-4 flex flex-wrap items-center gap-2" data-testid="purpose-only-filter-bar">
      <PurposeFilterControl />
      {purpose.active && (
        <button
          type="button"
          onClick={purpose.clear}
          className="shrink-0 whitespace-nowrap rounded-md border border-[var(--color-border)] px-3 py-2 text-xs text-[var(--text-muted)] hover:text-[var(--text-primary)]"
        >
          {t("common:filters.reset")}
        </button>
      )}
    </div>
  );
}
