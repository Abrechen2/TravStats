import { useCallback, useEffect, useState, type JSX } from "react";
import { isAxiosError } from "axios";

import { useTranslation } from "../../hooks/useTranslation";
import { logger } from "../../lib/logger";
import { mailIntakeApi } from "../../lib/api/mailIntake";
import {
  mailImportResultsApi,
  type MailImportResult,
  type MailImportRun,
  type MailResultAction,
} from "../../lib/api/mailImportResults";
import { Card } from "../ui/Card";
import MailResultOverlay from "./MailResultOverlay";

const POLL_MS = 1000;
const PAGE_SIZE = 50;

const errorCode = (error: unknown): string | null =>
  isAxiosError(error)
    ? ((error.response?.data as { code?: string } | undefined)?.code ?? null)
    : null;

/**
 * "Mails auswerten" (spec 2026-11-30-mail-import-results): the server reads every mail and
 * matches it against the account; each result names its state and offers exactly the actions
 * the server allows. An exact match was already filed by the server and shows with its undo.
 * Renders nothing on an account without a mailbox and no open results.
 */
export default function MailImportResultsSection(): JSX.Element | null {
  const { t } = useTranslation(["mailIntake", "common"]);
  const [items, setItems] = useState<MailImportResult[]>([]);
  const [auto, setAuto] = useState<MailImportResult[]>([]);
  const [visible, setVisible] = useState(false);
  const [run, setRun] = useState<MailImportRun | null>(null);
  const [notice, setNotice] = useState<{ text: string; undoToken?: string | null } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [unevaluated, setUnevaluated] = useState<number | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    try {
      const [open, status] = await Promise.all([
        mailImportResultsApi.open(),
        mailIntakeApi.status(),
      ]);
      setItems(open.items);
      setUnevaluated(open.unevaluatedCount);
      setVisible(open.items.length > 0 || !!status.source);
    } catch (error) {
      // An older server has no such route: the section stays away instead of complaining.
      logger.warn("Failed to load the mail import results:", error);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const fail = (error: unknown): void => {
    const code = errorCode(error);
    logger.error("Mail import action failed", error);
    console.warn("[mail import] action failed", code ?? error);
    const known = ["ALREADY_RECORDED", "MAIL_IMPORT_RUNNING", "MAIL_RESULT_NOTHING_TO_DO"];
    setFailure(t(`mailIntake:results.errors.${known.includes(code ?? "") ? code : "generic"}`));
  };

  const follow = async (jobId: string): Promise<void> => {
    let cursor: string | null = null;
    const autoDone: MailImportResult[] = [];
    for (;;) {
      const page = await mailImportResultsApi.runResults(jobId, cursor);
      cursor = page.nextCursor ?? cursor;
      autoDone.push(...page.items.filter((i) => i.resolution?.auto));
      setRun(page.run);
      // A full page means more results wait; a finished run is read to its end before stopping.
      const fullPage = page.items.length >= PAGE_SIZE;
      if (page.run.status !== "running" && !fullPage) break;
      if (!fullPage) await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    }
    setAuto(autoDone);
  };

  const evaluate = async (start: () => Promise<{ jobId: string }>): Promise<void> => {
    setFailure(null);
    setNotice(null);
    try {
      const { jobId } = await start();
      await follow(jobId);
    } catch (error) {
      fail(error);
    }
    await load();
  };

  const act = async (item: MailImportResult, action: MailResultAction, body: object = {}) => {
    setOpenId(null);
    if (action === "retry") return evaluate(() => mailImportResultsApi.retry(item.resultId));
    setFailure(null);
    try {
      const answer = await mailImportResultsApi.act(item.resultId, action, body);
      setNotice({ text: t("mailIntake:results.done"), undoToken: answer.undoToken });
    } catch (error) {
      fail(error);
    }
    await load();
  };

  const undo = async (token: string): Promise<void> => {
    setFailure(null);
    try {
      await mailImportResultsApi.undo(token);
      setNotice(null);
      setAuto((list) => list.filter((i) => i.resolution?.undoToken !== token));
    } catch (error) {
      fail(error);
    }
    await load();
  };

  if (!visible) return null;
  const running = run?.status === "running";

  const buttons = (item: MailImportResult): JSX.Element[] =>
    item.allowedActions.flatMap((action) =>
      action === "assign"
        ? item.candidates.map((c) => (
            <button
              key={`assign-${c.id}`}
              type="button"
              className="btn-secondary"
              onClick={() => void act(item, "assign", { entryId: c.id, entryType: c.type })}
            >
              {t("mailIntake:results.actions.assign", { label: c.label ?? c.type })}
            </button>
          ))
        : [
            <button
              key={action}
              type="button"
              className={action === "dismiss" ? "btn-secondary" : "btn-primary"}
              onClick={() => void act(item, action)}
            >
              {t(`mailIntake:results.actions.${action}`)}
            </button>,
          ]
    );

  const renderRow = (item: MailImportResult): JSX.Element => (
    <li
      key={item.resultId}
      data-testid="mail-result"
      className="flex flex-wrap items-center justify-between gap-2"
    >
      <button
        type="button"
        className="flex flex-col"
        style={{ color: "var(--ts-text)", textAlign: "left" }}
        aria-label={t("mailIntake:results.overlay.open")}
        onClick={() => setOpenId(item.resultId)}
      >
        <strong>
          {t(`mailIntake:results.states.${item.state}`)}
          {item.resolution?.auto ? ` · ${t("mailIntake:results.autoAttached")}` : ""}
        </strong>
        <span className="t-caption">
          {[item.label ?? item.subject, item.provider, item.startDate].filter(Boolean).join(" · ")}
        </span>
        {item.change?.summary && <span className="t-caption">{item.change.summary}</span>}
        {item.error && (
          <span className="t-caption">
            {t(`mailIntake:reasons.${item.error.code}`, { defaultValue: item.error.code })}
          </span>
        )}
      </button>
      <span className="flex flex-wrap items-center gap-2">
        {item.resolution?.auto && item.resolution.undoToken ? (
          <button
            type="button"
            className="btn-secondary"
            onClick={() => void undo(item.resolution!.undoToken!)}
          >
            {t("mailIntake:results.undo")}
          </button>
        ) : (
          buttons(item)
        )}
      </span>
    </li>
  );

  // Recorded rows without an action only clutter: they sit in a closed group.
  const isDone = (i: MailImportResult) => i.state === "recorded" && !i.resolution;
  const recorded = items.filter(isDone);
  const open = items.filter((i) => !isDone(i));
  const opened = [...auto, ...items].find((i) => i.resultId === openId) ?? null;

  return (
    <Card
      style={{ marginBottom: "var(--ts-space-xl)" }}
      aria-labelledby="mail-results-title"
      data-testid="mail-import-results"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3
          id="mail-results-title"
          style={{ fontSize: 16, fontWeight: 700, color: "var(--ts-text-bright)" }}
        >
          {t("mailIntake:results.title")}
        </h3>
        <button
          type="button"
          className="btn-primary"
          disabled={running}
          onClick={() => void evaluate(() => mailImportResultsApi.start({ all: true }))}
        >
          {unevaluated === null
            ? t("mailIntake:results.evaluateAll")
            : t("mailIntake:results.evaluateAllCount", { count: unevaluated })}
        </button>
      </div>
      {run && (
        <p className="t-caption" role="status">
          {run.status === "failed"
            ? t("mailIntake:results.errors.runFailed")
            : t("mailIntake:results.progress", { done: run.done, total: run.total })}
        </p>
      )}
      {failure && (
        <p role="alert" style={{ color: "var(--ts-bad)", marginTop: "var(--ts-space-sm)" }}>
          {failure}
        </p>
      )}
      {notice && (
        <p role="status" className="t-caption">
          {notice.text}{" "}
          {notice.undoToken && (
            <button type="button" className="btn-link" onClick={() => void undo(notice.undoToken!)}>
              {t("mailIntake:results.undo")}
            </button>
          )}
        </p>
      )}
      <ul
        className="flex flex-col"
        style={{ gap: "var(--ts-space-sm)", marginTop: "var(--ts-space-md)" }}
      >
        {[...auto, ...open].map(renderRow)}
      </ul>
      {recorded.length > 0 && (
        <details data-testid="mail-results-done" style={{ marginTop: "var(--ts-space-md)" }}>
          <summary>{t("mailIntake:results.doneGroup", { count: recorded.length })}</summary>
          <ul
            className="flex flex-col"
            style={{ gap: "var(--ts-space-sm)", marginTop: "var(--ts-space-sm)" }}
          >
            {recorded.map(renderRow)}
          </ul>
        </details>
      )}
      {opened && (
        <MailResultOverlay
          item={opened}
          actions={opened.resolution ? null : buttons(opened)}
          onClose={() => setOpenId(null)}
        />
      )}
    </Card>
  );
}
