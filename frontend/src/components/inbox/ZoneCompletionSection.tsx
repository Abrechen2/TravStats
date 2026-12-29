import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";

import { useTranslation } from "../../hooks/useTranslation";
import {
  zoneCompletionApi,
  type ZoneCardRow,
  type ZoneCompletionCard,
} from "../../lib/api/zoneCompletion";
import { logger } from "../../lib/logger";
import { Button } from "../ui";
import { Card } from "../ui/Card";
import { Icon } from "../ui/Icon";
import InfoLine from "../ui/InfoLine";
import AppliedLine from "./zoneCompletion/AppliedLine";
import { legacyOf, localStamp, routeText } from "./zoneCompletion/rowText";
import ZoneChoiceSections, { isChoiceRow } from "./zoneCompletion/ZoneChoiceSections";

/**
 * "Zeitzonen einmal prüfen" — the one card of the zone completion (spec 2026-12-11). It shows what
 * the server's dry run found per domain, the exceptions in their own sections and a before/after
 * sample; "Übernehmen" confirms exactly the shown rows (the card's token) plus the entries the
 * account picked an answer for one by one; a legacy flight without a pick gets its default reading
 * (shown with the reason) and "leave as is" keeps it. Nothing is written before that. A failure is
 * said in place, never a silently empty card.
 */

const POLL_MS = 3000;
const RUNNING = new Set(["confirmed", "applying", "undoing"]);
const OPEN = new Set(["dry_run", "failed"]);
type ErrorKey = "load" | "confirm" | "tokenMismatch" | "undo" | "recheck";

const httpStatus = (err: unknown): number | undefined =>
  (err as { response?: { status?: number } })?.response?.status;

export default function ZoneCompletionSection(): JSX.Element | null {
  const { t } = useTranslation(["pendingUpdates"]);
  const [card, setCard] = useState<ZoneCompletionCard | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ErrorKey | null>(null);
  const [picks, setPicks] = useState<Record<string, string>>({});
  const [includeUnseen, setIncludeUnseen] = useState(false);
  // Details of an applied run: the one-line summary opens into the full card.
  const [details, setDetails] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    try {
      setCard(await zoneCompletionApi.card());
    } catch (err) {
      logger.warn("Failed to load the zone completion card:", err);
      setError("load");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const status = card?.run.status;
  useEffect(() => {
    if (!status || !RUNNING.has(status)) return undefined;
    const id = setInterval(() => void load(), POLL_MS);
    return () => clearInterval(id);
  }, [status, load]);

  const act = async (key: ErrorKey, work: () => Promise<unknown>): Promise<void> => {
    setBusy(true);
    try {
      await work();
      setError(null);
      setPicks({});
      setIncludeUnseen(false);
      setDetails(false);
    } catch (err) {
      logger.warn(`Zone completion ${key} failed:`, err);
      setError(key === "confirm" && httpStatus(err) === 409 ? "tokenMismatch" : key);
    } finally {
      setBusy(false);
      await load();
    }
  };

  if (!card && !error) return null;

  // Applied and nothing to confirm: one line, the full card only behind "Details". A new run
  // (a check that found something) has its own id, so it is never hidden by this one's state.
  const applied =
    card?.run.status === "applied" && !card.confirmToken && card.run.skipped === 0 && !error;
  if (card && applied && !details) {
    return (
      <AppliedLine
        key={card.run.id}
        card={card}
        busy={busy}
        onUndo={() => void act("undo", () => zoneCompletionApi.undo(card.run.id))}
        onDetails={() => setDetails(true)}
      />
    );
  }

  const run = card?.run;
  const counts = Object.values(card?.counts.domains ?? {}).reduce(
    (acc, d) => ({
      write: acc.write + d.write,
      report: acc.report + d.report,
      ask: acc.ask + d.ask,
    }),
    { write: 0, report: 0, ask: 0 }
  );
  const rowLine = (r: ZoneCardRow): string => {
    const legacy = legacyOf(r);
    return [
      legacy ? routeText(legacy.route) : t(`pendingUpdates:zoneCompletion.domains.${r.domain}`),
      r.sample ? `${localStamp(r.sample.before)} → ${localStamp(r.sample.after)}` : null,
      r.zone ?? (r.candidates.length > 0 ? r.candidates.join(" / ") : null),
      legacy?.placeholder ? t("pendingUpdates:zoneCompletion.legacy.placeholder") : null,
      legacy?.noZone ? t("pendingUpdates:zoneCompletion.legacy.noZone") : null,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const chosen = picks;
  const pickCount = Object.keys(chosen).length;
  const open = Boolean(run && OPEN.has(run.status) && card?.confirmToken);

  return (
    <Card
      id="zone-completion"
      style={{ marginBottom: "var(--ts-space-xl)" }}
      aria-labelledby="zone-completion-title"
    >
      <h3
        id="zone-completion-title"
        className="flex items-center gap-2"
        style={{ fontSize: 16, fontWeight: 700, color: "var(--ts-text-bright)" }}
      >
        <Icon name="clock" />
        {t("pendingUpdates:zoneCompletion.title")}
      </h3>
      <InfoLine
        style={{ marginTop: "var(--ts-space-xs)" }}
        text={
          applied
            ? t("pendingUpdates:zoneCompletion.applied.intro")
            : t("pendingUpdates:zoneCompletion.intro", {
                count: counts.write + counts.ask + counts.report,
              })
        }
        more={t("pendingUpdates:zoneCompletion.introMore")}
        subject={t("pendingUpdates:zoneCompletion.title")}
      />
      {error && (
        <p
          role="alert"
          className="t-caption"
          style={{ marginTop: "var(--ts-space-md)", color: "var(--ts-warn)" }}
        >
          {t(`pendingUpdates:zoneCompletion.errors.${error}`)}
        </p>
      )}
      {run && card && (
        <>
          {!applied && (
            <p
              className="text-sm"
              style={{ marginTop: "var(--ts-space-md)" }}
              data-testid="zone-completion-counts"
            >
              {t("pendingUpdates:zoneCompletion.counts", {
                write: counts.write,
                report: counts.report,
                ask: counts.ask,
              })}
            </p>
          )}
          <ul className="t-caption" style={{ marginTop: "var(--ts-space-xs)" }}>
            {Object.entries(card.counts.domains).map(([domain, d]) => (
              <li key={domain}>
                {t(`pendingUpdates:zoneCompletion.domains.${domain}`)}: {d.write} / {d.report} /{" "}
                {d.ask}
              </li>
            ))}
          </ul>
          {card.samples.some((r) => r.sample?.before) && (
            <div style={{ marginTop: "var(--ts-space-md)" }}>
              <p className="t-caption">{t("pendingUpdates:zoneCompletion.samples")}</p>
              <ul className="text-sm" data-testid="zone-completion-samples">
                {card.samples
                  .filter((r) => r.sample?.before)
                  .map((r, i) => (
                    <li key={`${r.domain}-${i}`}>{rowLine(r)}</li>
                  ))}
              </ul>
            </div>
          )}
          <ZoneChoiceSections
            card={card}
            open={open}
            picks={picks}
            onPick={(rowId, key) => setPicks((p) => ({ ...p, [rowId]: key }))}
          />
          {Object.entries(card.sections)
            .filter(
              ([, section]) =>
                section.rows.length === 0 || section.rows.some((r) => !isChoiceRow(r))
            )
            .map(([key, section]) => (
              <details
                key={key}
                style={{ marginTop: "var(--ts-space-md)" }}
                data-testid={`zone-section-${key}`}
              >
                <summary className="text-sm">
                  {t(`pendingUpdates:zoneCompletion.sections.${key}`, { defaultValue: key })} (
                  {section.count})
                </summary>
                <ul className="t-caption">
                  {section.rows
                    .filter((r) => !isChoiceRow(r))
                    .map((r, i) => (
                      <li key={`${key}-${i}`}>
                        {rowLine(r)}{" "}
                        {r.link && (
                          <Link to={r.link}>{t("pendingUpdates:zoneCompletion.open")}</Link>
                        )}
                      </li>
                    ))}
                </ul>
              </details>
            ))}
          {open && card.unseenChoices > 0 && (
            <label className="mt-3 flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={includeUnseen}
                onChange={(e) => setIncludeUnseen(e.target.checked)}
              />
              <span>
                {t("pendingUpdates:zoneCompletion.actions.includeUnseen", {
                  count: card.unseenChoices,
                })}
              </span>
            </label>
          )}
          <ZoneCompletionStatus card={card} />
          <p className="t-caption" style={{ marginTop: "var(--ts-space-xs)" }}>
            {t("pendingUpdates:zoneCompletion.meta", {
              tzdata: run.tzdata ?? "?",
              resolver: run.resolver,
            })}
          </p>
          <div className="flex flex-wrap gap-2" style={{ marginTop: "var(--ts-space-md)" }}>
            {open && (counts.write > 0 || pickCount > 0 || run.status === "failed") && (
              <Button
                disabled={busy}
                onClick={() =>
                  void act("confirm", () =>
                    zoneCompletionApi.confirm(run.id, card.confirmToken as string, chosen, {
                      includeUnseen,
                    })
                  )
                }
              >
                {pickCount > 0
                  ? t("pendingUpdates:zoneCompletion.actions.confirmWithPicks", {
                      count: pickCount,
                    })
                  : t("pendingUpdates:zoneCompletion.actions.confirm")}
              </Button>
            )}
            {((run.status === "applied" && run.applied > 0) ||
              run.status === "undo_failed" ||
              (run.status === "failed" && run.applied > 0)) && (
              <Button
                disabled={busy}
                onClick={() => void act("undo", () => zoneCompletionApi.undo(run.id))}
              >
                {t("pendingUpdates:zoneCompletion.actions.undo")}
              </Button>
            )}
            {applied && (
              <Button disabled={busy} onClick={() => setDetails(false)}>
                {t("pendingUpdates:zoneCompletion.applied.collapse")}
              </Button>
            )}
            {!RUNNING.has(run.status) && (
              <Button
                disabled={busy}
                onClick={() => void act("recheck", () => zoneCompletionApi.dryRun())}
              >
                {t("pendingUpdates:zoneCompletion.actions.recheck")}
              </Button>
            )}
          </div>
        </>
      )}
    </Card>
  );
}

function ZoneCompletionStatus({ card }: { card: ZoneCompletionCard }): JSX.Element | null {
  const { t } = useTranslation(["pendingUpdates"]);
  const { run } = card;
  if (run.status === "dry_run") return null;
  const failed = run.status === "failed" || run.status === "undo_failed";
  return (
    <p
      role={failed ? "alert" : "status"}
      className="text-sm"
      style={{ marginTop: "var(--ts-space-md)", color: failed ? "var(--ts-warn)" : undefined }}
    >
      {t(`pendingUpdates:zoneCompletion.status.${run.status}`, {
        done: run.done,
        total: run.total,
        applied: run.applied,
        skipped: run.skipped,
        error: run.error ?? "",
      })}
    </p>
  );
}
