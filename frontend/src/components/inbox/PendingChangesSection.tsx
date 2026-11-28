import { useCallback, useEffect, useState } from "react";
import type { JSX } from "react";
import { Link } from "react-router-dom";

import { useTranslation } from "../../hooks/useTranslation";
import { sharingApi } from "../../lib/api/sharing";
import { logger } from "../../lib/logger";
import { dateLocaleForLanguage } from "../../lib/units";
import { reportPageError } from "../../store/pageErrorStore";
import { useToastStore } from "../../store/toastStore";
import type { PendingChange, PendingItem } from "../../types/sharingPending";
import { sharingErrorKey } from "../sharing/sharingCopy";
import { Button, Card, InlineError, Pill } from "../ui";
import { Icon } from "../ui/Icon";
import { changeTitle, changeValues, senderName, tickedByDefault } from "./pendingChangeCopy";
import { relativeTimeFromNow } from "./relativeTime";

const NS = "sharing:inbox.pending";
const BOX_MAX_HEIGHT = 280;

/**
 * Changes the other member of a linked trip made, waiting for confirmation (owner, 2026-11-28):
 * one card per trip and sender, a line per entry and fact, "Alle übernehmen" for the ticked ones
 * (a downgrade and a delete start unticked), per line Übernehmen / Ablehnen, and "Alle ablehnen".
 * Handled items collapse into the compact "Erledigt" box. A failure stays on the card.
 */
export default function PendingChangesSection({
  onCount,
}: {
  onCount?: (count: number) => void;
}): JSX.Element | null {
  const { t, i18n } = useTranslation(["sharing"]);
  const locale = dateLocaleForLanguage(i18n.language);
  const addToast = useToastStore((s) => s.addToast);
  const [items, setItems] = useState<PendingItem[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [unticked, setUnticked] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    try {
      const list = await sharingApi.listPending();
      setItems(list);
      setLoadError(null);
      onCount?.(list.filter((i) => i.decidedAt === null).length);
    } catch (error) {
      logger.error("Failed to load held sharing changes:", error);
      setLoadError(t(`${NS}.loadFailed`));
    }
  }, [onCount, t]);

  useEffect(() => {
    void load();
  }, [load]);

  const isTicked = (c: PendingChange) => (c.id in unticked ? !unticked[c.id] : tickedByDefault(c));

  const decide = async (item: PendingItem, how: "apply" | "reject", ids?: string[]) => {
    setBusy(item.id);
    setErrors(({ [item.id]: _gone, ...rest }) => rest);
    try {
      const result = await sharingApi.decidePending(item.id, how, ids);
      addToast(
        "success",
        t(`${NS}.${how === "apply" ? "applied" : "rejected"}`, { count: result.decided })
      );
      await load();
    } catch (error) {
      logger.error(`Failed to ${how} held sharing changes:`, error);
      const message = t(sharingErrorKey(error, `${NS}.decideFailed`));
      setErrors((prev) => ({ ...prev, [item.id]: message }));
      reportPageError(message);
    } finally {
      setBusy(null);
    }
  };

  if (loadError)
    return (
      <InlineError testId="share-pending-load-error">
        {loadError}{" "}
        <button type="button" className="underline" onClick={() => void load()}>
          {t("sharing:inbox.errors.retry")}
        </button>
      </InlineError>
    );
  if (!items || items.length === 0) return null;
  const open = items.filter((i) => i.decidedAt === null);
  const done = items.filter((i) => i.decidedAt !== null);

  return (
    <section aria-label={t(`${NS}.title`)} className="space-y-3" data-testid="share-pending">
      {open.length > 0 && <h2 className="t-label-mono">{t(`${NS}.title`)}</h2>}
      {open.map((item) => {
        const chosen = item.changes.filter(isTicked).map((c) => c.id);
        const all = chosen.length === item.changes.length;
        const off = busy === item.id;
        return (
          <Card key={item.id} data-testid="share-pending-item">
            <p className="mb-3 text-sm">
              {t(`${NS}.head`, {
                name: senderName(item, t),
                count: item.changes.length,
                trip: item.tripName ?? t("sharing:inbox.notices.unknownTrip"),
              })}{" "}
              <Link to={`/trips/${item.tripId}`} className="text-sm">
                {t("sharing:inbox.notices.open")}
              </Link>
            </p>
            <ul className="mb-3 flex flex-col gap-2">
              {item.changes.map((change) => {
                const values = changeValues(change, locale, t);
                return (
                  <li
                    key={change.id}
                    data-testid="share-pending-change"
                    className="flex flex-wrap items-start gap-2 rounded-md px-2 py-2 text-sm"
                    style={{ border: "1px solid var(--ts-border)" }}
                  >
                    <label className="flex min-h-11 min-w-0 flex-1 items-start gap-2">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={isTicked(change)}
                        disabled={off}
                        onChange={(e) =>
                          setUnticked((prev) => ({ ...prev, [change.id]: !e.target.checked }))
                        }
                      />
                      <span className="min-w-0 flex-1">
                        <span style={{ color: "var(--ts-text-bright)" }}>
                          {changeTitle(change, t)}
                        </span>
                        {values && !change.conflict && (
                          <span className="block t-caption">
                            {values[0]} → {values[1]}
                          </span>
                        )}
                        {values && change.conflict && (
                          <span className="block t-caption">
                            {t(`${NS}.mine`, { value: values[0] })} ·{" "}
                            {t(`${NS}.theirs`, { name: senderName(item, t), value: values[1] })}
                          </span>
                        )}
                        <span className="mt-1 flex flex-wrap gap-1">
                          {change.conflict && (
                            <Pill color="var(--ts-warn)">{t(`${NS}.conflict`)}</Pill>
                          )}
                          {change.downgrade && (
                            <Pill color="var(--ts-bad)">{t(`${NS}.downgrade`)}</Pill>
                          )}
                        </span>
                      </span>
                    </label>
                    <div className="flex gap-2">
                      <Button
                        disabled={off}
                        onClick={() => void decide(item, "apply", [change.id])}
                      >
                        {t(
                          `${NS}.${change.kind === "delete" ? "deleteMine" : change.conflict ? "takeTheirs" : "apply"}`
                        )}
                      </Button>
                      <Button
                        disabled={off}
                        onClick={() => void decide(item, "reject", [change.id])}
                      >
                        {t(
                          `${NS}.${change.kind === "delete" ? "keepMine" : change.conflict ? "keepMineValue" : "reject"}`
                        )}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                disabled={off || chosen.length === 0}
                onClick={() => void decide(item, "apply", chosen)}
              >
                {all ? t(`${NS}.applyAll`) : t(`${NS}.applyChosen`, { count: chosen.length })}
              </Button>
              <Button disabled={off} onClick={() => void decide(item, "reject")}>
                {t(`${NS}.rejectAll`)}
              </Button>
            </div>
            {errors[item.id] && <InlineError className="mt-2">{errors[item.id]}</InlineError>}
          </Card>
        );
      })}
      <PendingDoneBox items={done} locale={locale} />
    </section>
  );
}

/** Handled items, one compact line each, collapsed by default (the rc.52 "Erledigt" box). */
function PendingDoneBox({ items, locale }: { items: PendingItem[]; locale: string }) {
  const { t } = useTranslation(["sharing"]);
  const [open, setOpen] = useState(false);
  if (items.length === 0) return null;
  return (
    <div data-testid="share-pending-done" className="space-y-2">
      <button
        type="button"
        className="t-label-mono flex min-h-11 items-center gap-1"
        aria-expanded={open}
        aria-controls="share-pending-done-list"
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name={open ? "chevron-down" : "chevron-right"} size={16} />
        {t(`${NS}.doneTitle`, { count: items.length })}
      </button>
      {open && (
        <ul
          id="share-pending-done-list"
          className="flex flex-col overflow-y-auto rounded-md"
          style={{
            maxHeight: BOX_MAX_HEIGHT,
            border: "1px solid var(--ts-border)",
            background: "var(--ts-surface2)",
          }}
        >
          {items.map((item) => (
            <li
              key={item.id}
              className="flex min-h-11 items-center gap-2 px-3 py-2 text-sm"
              data-testid="share-pending-done-line"
            >
              <Icon name="check" size={16} />
              <span className="min-w-0 flex-1 truncate">
                <span style={{ color: "var(--ts-text-bright)" }}>
                  {item.tripName ?? t("sharing:inbox.notices.unknownTrip")} ·{" "}
                </span>
                {t(`${NS}.doneLine`, { applied: item.applied, rejected: item.rejected })}
              </span>
              <span className="t-caption shrink-0">
                {relativeTimeFromNow(item.decidedAt ?? item.updatedAt, locale, undefined, {
                  style: "short",
                })}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
