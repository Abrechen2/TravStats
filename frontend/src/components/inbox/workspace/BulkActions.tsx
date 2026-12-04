import { useState, type JSX } from "react";
import { useTranslation } from "../../../hooks/useTranslation";
import { useConfirmDialog } from "../../../hooks/useConfirmDialog";
import { answerInBulk, type BulkResult } from "../../../lib/api/inboxBulk";
import { dataQualityFlagsApi } from "../../../lib/api/dataQualityFlags";
import { tripSuggestionsApi } from "../../../lib/api/tripSuggestions";
import Button from "../../ui/Button";
import { W, type InboxItem } from "./model";

type Undo = { kind: BulkResult["kind"]; id: string };
type Line = { ok: boolean; text: string; failures: string[]; undo: Undo[] };

/**
 * The kinds the server accepts without input (`services/inbox/bulk.ts`): a flight update as
 * proposed, a GPS stay that names its place. Everything else — a trip's name and members, a
 * country verdict, a photo's trip, a data question — would only come back as "braucht Eingabe",
 * so "annehmen" is not offered for it (owner 2026-12-05).
 */
const ACCEPTS_AS_IS: ReadonlySet<string> = new Set(["updates", "dawarich"]);
/** The most items one bulk or undo request carries (server `BULK_MAX`, undo schema). */
export const CHUNK = 200;

/** `items` cut into requests of at most `CHUNK`. */
export function inChunks<T>(items: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let at = 0; at < items.length; at += CHUNK) out.push(items.slice(at, at + CHUNK));
  return out;
}

/**
 * "Alle annehmen" / "Alle ablehnen" for a group (a trip) or the filtered set (owner 2026-11-26,
 * 2026-12-05: on the WHOLE filtered set, with "Alle anzeigen" loaded). The bar names what it acts
 * on; the confirmation names the exact count and the kinds. Each item is answered on its own;
 * failures are listed with their reason, and an answer the kind can take back is undoable.
 */
export default function BulkActions({
  items,
  onDone,
  testId,
  tripsCapped = null,
}: {
  items: InboxItem[];
  onDone: () => void | Promise<void>;
  testId?: string;
  /** Only part of the trip suggestions is loaded: the bar says so instead of acting silently. */
  tripsCapped?: { shown: number; total: number } | null;
}): JSX.Element | null {
  const { t } = useTranslation(["dataQuality"]);
  const { confirm, confirmDialog } = useConfirmDialog();
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<Line | null>(null);
  if (items.length < 2 && !line) return null;
  const acceptable = items.filter((i) => ACCEPTS_AS_IS.has(i.source));

  const kinds = (of: InboxItem[]) => {
    const by = new Map<string, number>();
    for (const i of of) by.set(i.source, (by.get(i.source) ?? 0) + 1);
    return [...by.entries()].map(([k, n]) => `${n} ${t(`${W}.sources.${k}`)}`).join(", ");
  };
  const subject = (r: BulkResult) =>
    items.find((i) => i.source === r.kind && i.data.id === r.id)?.subject ?? r.id;

  const run = async (action: "accept" | "reject") => {
    const target = action === "accept" ? acceptable : items;
    const ok = await confirm({
      title: t(`${W}.bulk.${action}Title`),
      message: [
        t(`${W}.bulk.summary`, { count: target.length, kinds: kinds(target) }),
        t(`${W}.bulk.${action}Note`, {
          count: target.length,
          rest: items.length - acceptable.length,
        }),
      ].join("\n"),
      confirmText: t(`${W}.bulk.${action}`),
      destructive: action === "reject",
    });
    if (!ok) return;
    setBusy(true);
    setLine(null);
    try {
      const all = target.map((i) => ({ kind: i.source, id: String(i.data.id) }));
      const results: BulkResult[] = [];
      let broken = false;
      for (const chunk of inChunks(all)) {
        const failed = chunk.map((c) => ({ ...c, outcome: "failed" as const, reason: "failed" }));
        if (broken) {
          results.push(...failed);
          continue;
        }
        try {
          results.push(...(await answerInBulk(action, chunk)));
        } catch (e) {
          // Nothing answered yet: the whole request failed. Otherwise the earlier chunks were
          // written — keep their outcomes (and undo), name the rest as failed, and reload.
          if (results.length === 0) throw e;
          console.warn("inbox bulk answer failed part-way", e);
          broken = true;
          results.push(...failed);
        }
      }
      const n = (o: BulkResult["outcome"]) => results.filter((r) => r.outcome === o).length;
      setLine({
        ok: n("failed") === 0,
        text: t(`${W}.bulk.result`, {
          done: n("done"),
          skipped: n("skipped"),
          failed: n("failed"),
        }),
        failures: results
          .filter((r) => r.outcome === "failed")
          .map(
            (r) =>
              `${subject(r)}: ${t(`${W}.bulk.reasons.${r.reason}`, { defaultValue: r.reason ?? "" })}`
          ),
        undo: results
          .filter((r) => r.undoable && r.outcome === "done")
          .map((r) => ({ kind: r.kind, id: r.id })),
      });
      await onDone();
    } catch (e) {
      console.warn("inbox bulk answer failed", e);
      setLine({ ok: false, text: t(`${W}.bulk.failed`), failures: [], undo: [] });
    } finally {
      setBusy(false);
    }
  };

  const undo = async (answers: Undo[]) => {
    setBusy(true);
    let failed = 0;
    const trips = answers.filter((a) => a.kind === "trips").map((a) => a.id);
    for (const chunk of inChunks(trips)) {
      try {
        const undone = await tripSuggestionsApi.undoDismissals(chunk);
        failed += chunk.length - undone;
      } catch (e) {
        console.warn("inbox bulk undo failed", "trips", e);
        failed += chunk.length;
      }
    }
    for (const { id } of answers.filter((a) => a.kind === "review")) {
      try {
        await dataQualityFlagsApi.undo(id);
      } catch (e) {
        console.warn("inbox bulk undo failed", id, e);
        failed += 1;
      }
    }
    setLine({
      ok: failed === 0,
      text: failed ? t(`${W}.bulk.undoFailed`, { count: failed }) : t(`${W}.bulk.undone`),
      failures: [],
      undo: [],
    });
    setBusy(false);
    await onDone();
  };

  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      {items.length >= 2 && (
        <>
          <p className="t-caption">
            {t(`${W}.bulk.scope`, { count: items.length, kinds: kinds(items) })}
          </p>
          {tripsCapped &&
            tripsCapped.total > tripsCapped.shown &&
            items.some((i) => i.source === "trips") && (
              <p role="note" className="t-caption text-(--ts-warn)">
                {t(`${W}.bulk.tripsCapped`, tripsCapped)}
              </p>
            )}
          <div className="flex flex-wrap gap-2">
            {acceptable.length > 0 && (
              <Button disabled={busy} onClick={() => void run("accept")}>
                {t(`${W}.bulk.accept`)} ({acceptable.length})
              </Button>
            )}
            <Button disabled={busy} onClick={() => void run("reject")}>
              {t(`${W}.bulk.reject`)} ({items.length})
            </Button>
          </div>
          {acceptable.length < items.length && (
            <p className="t-caption">{t(`${W}.bulk.acceptOnly`)}</p>
          )}
        </>
      )}
      {line && (
        <div role={line.ok ? "status" : "alert"} className="t-caption">
          <p style={{ color: line.ok ? "var(--ts-good)" : "var(--ts-bad)" }}>{line.text}</p>
          {line.failures.length > 0 && (
            <ul>
              {line.failures.map((f, i) => (
                <li key={i}>{f}</li>
              ))}
            </ul>
          )}
          {line.undo.length > 0 && (
            <Button disabled={busy} onClick={() => void undo(line.undo)}>
              {t(`${W}.bulk.undo`, { count: line.undo.length })}
            </Button>
          )}
        </div>
      )}
      {confirmDialog}
    </div>
  );
}
