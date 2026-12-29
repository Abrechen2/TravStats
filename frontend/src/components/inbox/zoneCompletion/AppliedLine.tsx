import type { JSX } from "react";

import { useDismissedNotice } from "../../../hooks/useDismissedNotice";
import { useTranslation } from "../../../hooks/useTranslation";
import type { ZoneCompletionCard } from "../../../lib/api/zoneCompletion";
import { Card } from "../../ui/Card";
import { Icon } from "../../ui/Icon";

/**
 * An applied run with nothing left to decide is ONE line (owner, 2026-12-29, forgejo#470): how
 * many entries were written, undo, details, close. The close is remembered per run in this
 * browser, so a later run (a new check that found something) shows again. It is not part of the
 * inbox counter — that counts only the inbox workspace's own items.
 */

const linkClass = "t-caption min-h-11 px-2 underline";

interface Props {
  card: ZoneCompletionCard;
  busy: boolean;
  onUndo: () => void;
  onDetails: () => void;
}

export default function AppliedLine({ card, busy, onUndo, onDetails }: Props): JSX.Element | null {
  const { t } = useTranslation(["pendingUpdates"]);
  const { dismissed, dismiss } = useDismissedNotice(`zone-completion.${card.run.id}`);
  if (dismissed) return null;
  const base = "pendingUpdates:zoneCompletion.applied";
  return (
    <Card
      id="zone-completion"
      style={{ marginBottom: "var(--ts-space-xl)" }}
      data-testid="zone-completion-applied"
    >
      <div className="flex flex-wrap items-center gap-1 text-sm">
        <Icon name="clock" />
        <span style={{ color: "var(--ts-text-bright)", fontWeight: 600 }}>
          {t("pendingUpdates:zoneCompletion.title")}
        </span>
        <span>· {t(`${base}.line`, { count: card.run.applied })}</span>
        {card.run.applied > 0 && (
          <>
            <span aria-hidden="true">·</span>
            <button type="button" className={linkClass} disabled={busy} onClick={onUndo}>
              {t("pendingUpdates:zoneCompletion.actions.undo")}
            </button>
          </>
        )}
        <span aria-hidden="true">·</span>
        <button type="button" className={linkClass} onClick={onDetails}>
          {t(`${base}.details`)}
        </button>
        <button
          type="button"
          className="ml-auto flex min-h-11 min-w-11 items-center justify-center"
          aria-label={t(`${base}.close`)}
          onClick={dismiss}
        >
          <Icon name="x" size={16} />
        </button>
      </div>
    </Card>
  );
}
