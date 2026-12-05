import { useCallback, useEffect, useState } from "react";
import type { JSX } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import {
  recutErrorKey,
  tripRecutApi,
  type RecutCount,
  type RecutDate,
  type RecutPreview,
  type RecutWindow,
} from "../../lib/api/tripRecut";
import { formatLocalDate } from "../../lib/format";
import { spanText } from "../../pages/Track/map/trackLegFormat";
import Button from "../ui/Button";
import Dialog from "../ui/Dialog";
import InlineError from "../ui/InlineError";
import { Table, TableRow, type TableColumn } from "../ui/Table";
import { useTableHints } from "../ui/useTableHints";
import Toggletip from "../ui/Toggletip";

type Phase =
  | { kind: "loading" }
  | { kind: "ready"; preview: RecutPreview }
  | { kind: "empty" }
  | { kind: "applied"; changed: number }
  | { kind: "undone" }
  | { kind: "failed"; errorKey: string };

/**
 * Re-cut a trip's days on the traveller's own calendar (ADR 0004, owner decision 3). Opens on
 * the dry run — the server writes nothing — shows what would move, and applies only against
 * the fingerprint it read: when the data changed since, the server answers 409 and the dialog
 * says so and offers a fresh look instead of applying a stale diff. Every failure is a
 * sentence on screen, never the server's English and never a code.
 */
export default function TripRecutDialog({
  tripId,
  alreadyRecut = false,
  onClose,
  onChanged,
}: {
  tripId: string;
  /**
   * The server says this trip carries a re-cut. The contract has no such flag yet; an EMPTY
   * preview offers undo regardless, because a trip that is already re-cut has nothing left to cut.
   */
  alreadyRecut?: boolean;
  onClose: () => void;
  /** The trip's days moved (applied or undone): reload what shows them. */
  onChanged: () => void;
}): JSX.Element {
  const { t } = useTranslation(["trips", "track", "common"]);
  // A window ending at local midnight reads "24:00", like the day view, not "00:00".
  const windowText = (w: RecutWindow) =>
    `${spanText(Date.parse(w.fromAt), Date.parse(w.untilAt), w.zone, t)} ${w.zone}`;
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const [busy, setBusy] = useState(false);
  const [canUndo, setCanUndo] = useState(alreadyRecut);

  const look = useCallback(async (): Promise<void> => {
    setPhase({ kind: "loading" });
    try {
      const preview = await tripRecutApi.preview(tripId);
      setPhase(preview.changed === 0 ? { kind: "empty" } : { kind: "ready", preview });
    } catch (err) {
      setPhase({ kind: "failed", errorKey: recutErrorKey(err) });
    }
  }, [tripId]);

  useEffect(() => {
    void look();
  }, [look]);

  const apply = async (preview: RecutPreview) => {
    setBusy(true);
    try {
      const done = await tripRecutApi.apply(tripId, preview.fingerprint);
      if (done.changed === 0) {
        setPhase({ kind: "empty" });
      } else {
        setCanUndo(true);
        setPhase({ kind: "applied", changed: done.changed });
        onChanged();
      }
    } catch (err) {
      setPhase({ kind: "failed", errorKey: recutErrorKey(err) });
    } finally {
      setBusy(false);
    }
  };

  const undo = async () => {
    setBusy(true);
    try {
      await tripRecutApi.undo(tripId);
      setCanUndo(false);
      setPhase({ kind: "undone" });
      onChanged();
    } catch (err) {
      const none = (err as { response?: { status?: number } } | null)?.response?.status === 404;
      setPhase({
        kind: "failed",
        errorKey: none ? "trips:recut.errors.nothingToUndo" : recutErrorKey(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const count = (c: RecutCount | undefined, label: string) =>
    c && c.old !== c.new ? `${label} ${c.old} → ${c.new}` : null;
  const changes = (d: RecutDate) =>
    [
      count(d.stops, t("trips:recut.stops")),
      count(d.legs, t("trips:recut.legs")),
      count(d.km, t("trips:recut.km")),
      count(d.countryDays, t("trips:recut.countryDays")),
      d.overrides ? t("trips:recut.overrides", { count: d.overrides }) : null,
    ].filter((x): x is string => x !== null);

  const hints = useTableHints();
  const columns: TableColumn[] = [
    { key: "date", label: t("trips:recut.colDate"), min: 110 },
    { key: "before", label: t("trips:recut.colBefore"), min: 180, grow: 1 },
    { key: "after", label: t("trips:recut.colAfter"), min: 180, grow: 1 },
  ];
  const ready = phase.kind === "ready" ? phase.preview : null;
  const stale = phase.kind === "failed" && phase.errorKey === "trips:recut.errors.stale";
  return (
    <Dialog
      open
      onClose={onClose}
      maxWidth={720}
      busy={busy}
      closeLabel={t("common:buttons.close")}
      title={t("trips:recut.title")}
      footer={
        <>
          {(canUndo || phase.kind === "empty") && phase.kind !== "loading" && (
            <Button variant="secondary" disabled={busy} onClick={() => void undo()}>
              {t("trips:recut.undo")}
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            {t("common:buttons.close")}
          </Button>
          {(phase.kind === "failed" || phase.kind === "empty") && (
            <Button variant="secondary" disabled={busy} onClick={() => void look()}>
              {stale ? t("trips:recut.lookAgain") : t("trips:recut.retry")}
            </Button>
          )}
          {ready && (
            <Button variant="primary" disabled={busy} onClick={() => void apply(ready)}>
              {t("trips:recut.apply")}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col" style={{ gap: 12 }}>
        <p className="t-caption flex items-center gap-2">
          {t("trips:recut.intro")}
          <Toggletip content={t("trips:recut.helpMore")} subject={t("trips:recut.title")} />
        </p>
        {phase.kind === "loading" && (
          <p className="t-caption" role="status" data-testid="recut-loading">
            {t("trips:recut.loading")}
          </p>
        )}
        {phase.kind === "failed" && (
          <InlineError testId="recut-error">{t(phase.errorKey)}</InlineError>
        )}
        {phase.kind === "empty" && (
          <p className="t-body" role="status" data-testid="recut-empty">
            {t("trips:recut.empty")}
          </p>
        )}
        {phase.kind === "applied" && (
          <p className="t-body" role="status" data-testid="recut-applied">
            {t("trips:recut.applied", { count: phase.changed })}
          </p>
        )}
        {phase.kind === "undone" && (
          <p className="t-body" role="status" data-testid="recut-undone">
            {t("trips:recut.undone")}
          </p>
        )}
        {ready && (
          <>
            <div data-testid="recut-preview">
              <Table columns={columns} label={t("trips:recut.caption")} {...hints}>
                {ready.dates.map((d) => (
                  <TableRow
                    key={d.date}
                    testId={`recut-row-${d.date}`}
                    columns={columns}
                    cells={[
                      <strong key="d">{formatLocalDate(d.date)}</strong>,
                      d.oldWindows.length ? d.oldWindows.map(windowText).join(" · ") : "—",
                      <span key="n">
                        {d.newWindows.length
                          ? d.newWindows.map(windowText).join(" · ")
                          : t("trips:recut.skipped")}
                        {changes(d).length > 0 && (
                          <span className="t-caption block">{changes(d).join(" · ")}</span>
                        )}
                      </span>,
                    ]}
                  />
                ))}
              </Table>
            </div>
            {(ready.dawarichUtcRows ?? 0) > 0 && (
              <p className="t-caption" role="note" data-testid="recut-dawarich-note">
                {t("trips:recut.dawarichNote", { count: ready.dawarichUtcRows })}
              </p>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
