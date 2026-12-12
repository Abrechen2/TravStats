import type { JSX } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "../../hooks/useTranslation";
import type { BackgroundTaskState } from "../../lib/api/backgroundTasks";
import { profileDateTime } from "../../lib/profileInstant";
import InlineError from "../ui/InlineError";
import Pill from "../ui/Pill";
import { Card } from "../ui/Card";
import { token } from "../ui/tokens";
import { copyKeyOf, isRunning } from "./model";
import TaskProgress from "./TaskProgress";
import { useBackgroundTasks } from "./useBackgroundTasks";

const STATUS_TONE: Record<BackgroundTaskState["status"], string> = {
  idle: "status-historical",
  pending: "status-pending",
  running: "status-scheduled",
  done: "status-flown",
  failed: "status-cancelled",
  needsConfirmation: "status-scheduled",
};

/** "fertig · 32 Tage geändert": the status word, then what the task's own summary says. */
function useSummaryText(task: BackgroundTaskState): string {
  const { t } = useTranslation(["backgroundTasks"]);
  const status = t(`backgroundTasks:status.${task.status}`);
  const s = task.summary;
  if (!s) return status;
  if (typeof s.daysChanged === "number")
    return `${status} · ${t("backgroundTasks:summary.daysChanged", { count: s.daysChanged })}`;
  if (s.step === "check" || s.step === "apply")
    return `${status} · ${t(`backgroundTasks:summary.step.${s.step}`)}`;
  return status;
}

function TaskCard({ task }: { task: BackgroundTaskState }): JSX.Element {
  const { t } = useTranslation(["backgroundTasks"]);
  const line = useSummaryText(task);
  const started = profileDateTime(task.startedAt);
  const finished = profileDateTime(task.finishedAt);
  return (
    <Card
      data-testid={`background-task-${task.id}`}
      data-status={task.status}
      style={{ display: "flex", flexDirection: "column", gap: "var(--ts-space-sm)" }}
    >
      <div className="flex flex-wrap items-center" style={{ gap: "var(--ts-space-md)" }}>
        <h3 className="t-body min-w-0 flex-1" style={{ margin: 0, fontWeight: 600 }}>
          {t(`backgroundTasks:${task.titleKey}`)}
        </h3>
        <Pill color={token(STATUS_TONE[task.status])}>
          {t(`backgroundTasks:status.${task.status}`)}
        </Pill>
      </div>
      <p className="t-caption" style={{ margin: 0 }}>
        {t(`backgroundTasks:${copyKeyOf(task)}.what`)}
      </p>
      <p className="t-caption" style={{ margin: 0 }} data-testid="background-task-line">
        {line}
      </p>
      {isRunning(task) ? <TaskProgress task={task} /> : null}
      {started || finished ? (
        <p className="t-caption" style={{ margin: 0, color: "var(--ts-text-muted, inherit)" }}>
          {started ? `${t("backgroundTasks:startedAt")}: ${started}` : null}
          {started && finished ? " · " : null}
          {finished ? `${t("backgroundTasks:finishedAt")}: ${finished}` : null}
        </p>
      ) : null}
      {task.actionPath ? (
        <Link to={task.actionPath} className="t-caption" style={{ color: "var(--ts-accent)" }}>
          {t("backgroundTasks:detail")}
        </Link>
      ) : null}
    </Card>
  );
}

/** The settings page "Hintergrundaufgaben": every task of the account with its state. */
export default function BackgroundTasksOverview(): JSX.Element {
  const { t } = useTranslation(["backgroundTasks"]);
  const { tasks, loaded, failed } = useBackgroundTasks();
  return (
    <div className="flex flex-col" style={{ gap: "var(--ts-space-lg)" }}>
      <p className="t-body" style={{ margin: 0 }}>
        {t("backgroundTasks:intro")}
      </p>
      {failed ? (
        <InlineError tone="warning" testId="background-tasks-unreadable">
          {t("backgroundTasks:unreadable")}
        </InlineError>
      ) : null}
      {!loaded ? <p className="t-caption">{t("backgroundTasks:loading")}</p> : null}
      {loaded && !failed && tasks.length === 0 ? (
        <p className="t-caption">{t("backgroundTasks:empty")}</p>
      ) : null}
      {tasks.map((task) => (
        <TaskCard key={task.id} task={task} />
      ))}
    </div>
  );
}
