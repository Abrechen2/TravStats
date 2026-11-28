import { useState } from "react";
import type { JSX, ReactNode } from "react";

import { useTranslation } from "../../hooks/useTranslation";
import { dateLocaleForLanguage } from "../../lib/units";
import type { ShareNotice } from "../../types/sharing";
import { Icon } from "../ui/Icon";
import { doneIcon, doneResultKey } from "./noticeDone";
import { relativeTimeFromNow } from "./relativeTime";

/** The box's own height: a handful of lines, then it scrolls (owner, rc.52). */
const BOX_MAX_HEIGHT = 280;

/**
 * The done sharing notices as one compact line each (icon, trip, short result, relative time),
 * in a small scrollable box below the open ones, collapsed by default with its count (owner,
 * rc.52). A line opens the notice's full card in place.
 */
export function ShareNoticeDoneBox({
  notices,
  renderCard,
}: {
  notices: readonly ShareNotice[];
  renderCard: (notice: ShareNotice) => ReactNode;
}): JSX.Element | null {
  const { t, i18n } = useTranslation(["sharing"]);
  const locale = dateLocaleForLanguage(i18n.language);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  if (notices.length === 0) return null;
  const panelId = "share-notices-done";

  return (
    <section data-testid="share-notices-done" className="space-y-2">
      <button
        type="button"
        className="t-label-mono flex min-h-11 items-center gap-1"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name={open ? "chevron-down" : "chevron-right"} size={16} />
        {t("sharing:inbox.done.title", { count: notices.length })}
      </button>
      {open && (
        <ul
          id={panelId}
          className="flex flex-col overflow-y-auto rounded-md"
          style={{
            maxHeight: BOX_MAX_HEIGHT,
            border: "1px solid var(--ts-border)",
            background: "var(--ts-surface2)",
          }}
        >
          {notices.map((n) => {
            const after = n.after ?? {};
            const title = after.tripName ?? after.label ?? "";
            const isOpen = expanded === n.id;
            return (
              <li key={n.id} data-testid="share-notice-done-line">
                <button
                  type="button"
                  className="flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left text-sm"
                  aria-expanded={isOpen}
                  onClick={() => setExpanded(isOpen ? null : n.id)}
                >
                  <Icon name={doneIcon(n)} size={16} />
                  <span className="min-w-0 flex-1 truncate">
                    {title && <span style={{ color: "var(--ts-text-bright)" }}>{title} · </span>}
                    {t(doneResultKey(n))}
                  </span>
                  <span className="t-caption shrink-0">
                    {relativeTimeFromNow(n.createdAt, locale, undefined, { style: "short" })}
                  </span>
                </button>
                {isOpen && <div className="px-2 pb-2">{renderCard(n)}</div>}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
