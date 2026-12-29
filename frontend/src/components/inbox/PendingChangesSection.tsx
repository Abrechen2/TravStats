import { useCallback, useEffect, useState } from "react";
import type { JSX } from "react";
import { Link } from "react-router-dom";

import { useTranslation } from "../../hooks/useTranslation";
import { sharingApi } from "../../lib/api/sharing";
import { logger } from "../../lib/logger";
import { dateLocaleForLanguage } from "../../lib/units";
import { reportPageError } from "../../store/pageErrorStore";
import { useToastStore } from "../../store/toastStore";
import type { PendingItem } from "../../types/sharingPending";
import { sharingErrorKey } from "../sharing/sharingCopy";
import { Button, Card, InlineError, Pill } from "../ui";
import { Icon } from "../ui/Icon";
import {
  applySentence,
  hasOpenRows,
  pendingRows,
  rowTitle,
  senderName,
  type PendingRow,
} from "./pendingChangeCopy";
import { TRIP_LINK_REACH_DAYS, daysOutsideTrip } from "../../lib/tripForDate";
import { locationPhrase, possessive } from "../sharing/plainChanges";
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
      let list = await sharingApi.listPending();
      // The SERVER says an item is moot (equal facts, a point under 100 m away). Closing it keeps
      // the person's own values (reject): this load never applies anything to their entries.
      const moot = list.filter((i) => i.decidedAt === null && i.moot === true);
      if (moot.length > 0) {
        const closed = await Promise.allSettled(
          moot.map((i) =>
            sharingApi.decidePending(
              i.id,
              "reject",
              i.changes.filter((c) => c.moot).map((c) => c.id),
              true
            )
          )
        );
        closed.forEach((r) => {
          if (r.status === "rejected")
            logger.error("Failed to close a no-op held change:", r.reason);
        });
        list = await sharingApi.listPending();
      }
      setItems(list);
      setLoadError(null);
      onCount?.(list.filter((i) => hasOpenRows(i, locale, t)).length);
    } catch (error) {
      logger.error("Failed to load held sharing changes:", error);
      setLoadError(t(`${NS}.loadFailed`));
    }
  }, [onCount, t, locale]);

  useEffect(() => {
    void load();
  }, [load]);

  const isTicked = (row: PendingRow) =>
    row.ids[0] in unticked ? !unticked[row.ids[0]] : !row.downgrade && row.change.kind !== "delete";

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
  // An item with nothing left to decide (all its changes made no visible difference, or none
  // remain) is shown in "Erledigt", never as an empty card.
  const open = items.filter((i) => hasOpenRows(i, locale, t));
  const done = items.filter((i) => !hasOpenRows(i, locale, t));

  return (
    <section aria-label={t(`${NS}.title`)} className="space-y-3" data-testid="share-pending">
      {open.length > 0 && <h2 className="t-label-mono">{t(`${NS}.title`)}</h2>}
      {open.map((item) => {
        const { rows, hiddenIds } = pendingRows(item, locale, t);
        const ticked = rows.filter(isTicked);
        const chosen = [...ticked.flatMap((r) => r.ids), ...hiddenIds];
        const all = ticked.length === rows.length;
        const off = busy === item.id;
        const other = senderName(item, t);
        return (
          <Card key={item.id} data-testid="share-pending-item">
            <p className="mb-3 text-sm">
              {t(`${NS}.head`, {
                name: other,
                count: rows.length,
                trip: item.tripName ?? t("sharing:inbox.notices.unknownTrip"),
              })}{" "}
              <Link to={`/trips/${item.tripId}`} className="text-sm">
                {t("sharing:inbox.notices.open")}
              </Link>
            </p>
            <ul className="mb-3 flex flex-col gap-2">
              {rows.map((row) => (
                <PendingRowView
                  key={row.ids.join("+")}
                  row={row}
                  other={other}
                  locale={locale}
                  trip={{ startDate: item.tripStartDay ?? null, endDate: item.tripEndDay ?? null }}
                  disabled={off}
                  ticked={isTicked(row)}
                  onTick={(on) => setUnticked((prev) => ({ ...prev, [row.ids[0]]: !on }))}
                  onDecide={(how) => void decide(item, how, row.ids)}
                />
              ))}
            </ul>
            {hiddenIds.length > 0 && (
              <p className="t-caption mb-3" data-testid="share-pending-small">
                {t("sharing:plain.smallDiffs", { count: hiddenIds.length })}
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button
                variant="primary"
                disabled={off || chosen.length === 0}
                onClick={() => void decide(item, "apply", chosen)}
              >
                {all ? t(`${NS}.applyAll`) : t(`${NS}.applyChosen`, { count: ticked.length })}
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
                {item.applied + item.rejected === 0
                  ? t(`${NS}.doneNothing`)
                  : t(`${NS}.doneLine`, { applied: item.applied, rejected: item.rejected })}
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

/** One change in words: what it is, what Übernehmen does, and for a conflict both values. */
function PendingRowView({
  row,
  other,
  locale,
  trip,
  disabled,
  ticked,
  onTick,
  onDecide,
}: {
  row: PendingRow;
  other: string;
  locale: string;
  trip: { startDate: string | null; endDate: string | null };
  disabled: boolean;
  ticked: boolean;
  onTick: (on: boolean) => void;
  onDecide: (how: "apply" | "reject") => void;
}) {
  const { t, i18n } = useTranslation(["sharing", "trips"]);
  const { change, plain, conflict } = row;
  // A create far outside the trip's dates is most often a wrong year (forgejo#469); a note, no block.
  const away = change.kind === "create" ? daysOutsideTrip(trip, change.entryDay) : null;
  const isDelete = change.kind === "delete";
  const owner = possessive(other, i18n.language);
  const entry = change.label ?? t("sharing:inbox.notices.unknownEntry");
  const mine = plain ? plain.here || plain.label : "";
  const theirs = plain ? plain.there || plain.label : "";
  const loc = plain?.location ?? null;
  const detail = conflict
    ? loc
      ? locationPhrase(loc, locale, t, "locationFrom", { name: other })
      : plain
        ? `${t("sharing:plain.mineValue", { value: plain.here })} · ${t("sharing:plain.theirsValue", { name: other, value: plain.there })}`
        : ""
    : applySentence(row, locale, t);
  return (
    <li
      data-testid="share-pending-change"
      className="flex flex-wrap items-start gap-2 rounded-md px-2 py-2 text-sm"
      style={{ border: "1px solid var(--ts-border)" }}
    >
      <label className="flex min-h-11 min-w-0 flex-1 items-start gap-2">
        <input
          type="checkbox"
          className="mt-1"
          checked={ticked}
          disabled={disabled}
          onChange={(e) => onTick(e.target.checked)}
        />
        <span className="min-w-0 flex-1">
          <span style={{ color: "var(--ts-text-bright)" }}>{rowTitle(row, t)}</span>
          {conflict && (
            <span className="block t-caption">
              {t("sharing:plain.conflictLead", { entry, name: other })}
            </span>
          )}
          {detail && <span className="block t-caption">{detail}</span>}
          {away !== null && away > TRIP_LINK_REACH_DAYS && (
            <span
              className="block t-caption"
              style={{ color: "var(--warning, #b45309)" }}
              data-testid="share-pending-far"
            >
              {t("trips:farFromEntry", { days: TRIP_LINK_REACH_DAYS })}
            </span>
          )}
          {loc?.mapUrl && (
            <a
              className="t-caption underline"
              href={loc.mapUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              {t("sharing:plain.map")}
            </a>
          )}
          <span className="mt-1 flex flex-wrap gap-1">
            {conflict && <Pill color="var(--ts-warn)">{t(`${NS}.conflict`)}</Pill>}
            {row.downgrade && <Pill color="var(--ts-bad)">{t(`${NS}.downgrade`)}</Pill>}
          </span>
        </span>
      </label>
      <div className="flex gap-2">
        <Button disabled={disabled} onClick={() => onDecide("apply")}>
          {isDelete
            ? t(`${NS}.deleteMine`)
            : conflict
              ? t("sharing:plain.takeTheirs", { owner, value: theirs })
              : t(`${NS}.apply`)}
        </Button>
        <Button disabled={disabled} onClick={() => onDecide("reject")}>
          {isDelete
            ? t(`${NS}.keepMine`)
            : conflict
              ? t("sharing:plain.keepMine", { value: mine })
              : t(`${NS}.reject`)}
        </Button>
      </div>
    </li>
  );
}
