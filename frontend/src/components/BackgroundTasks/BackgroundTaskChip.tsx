import { useCallback, useEffect, useMemo, useRef, useState, type JSX } from "react";
import { Link } from "react-router-dom";
import { useClickOutside } from "../../hooks/useClickOutside";
import { useEscapeClose } from "../../hooks/useEscapeClose";
import { useTranslation } from "../../hooks/useTranslation";
import { Icon } from "../ui/Icon";
import { alpha } from "../ui/tokens";
import type { BackgroundTaskState } from "../../lib/api/backgroundTasks";
import { chipTasks, copyKeyOf, isRunning, type SeenMarks } from "./model";
import { readSeen, writeSeen } from "./seenMarks";
import TaskProgress from "./TaskProgress";
import { useBackgroundTasks } from "./useBackgroundTasks";

export const BACKGROUND_TASKS_PATH = "/settings/hintergrund";

/**
 * The header's small chip for background tasks (owner, 2026-12-11): there only while a task
 * runs, waits for the person, or finished within 24 h and has not been looked at. A button with
 * a spoken name; completion is announced politely. If the state cannot be read while something
 * was running, the chip stays and says so calmly instead of vanishing.
 */
export default function BackgroundTaskChip(): JSX.Element | null {
  const { t } = useTranslation(["backgroundTasks"]);
  const { tasks, failed } = useBackgroundTasks();
  const [seen, setSeen] = useState<SeenMarks>(readSeen);
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const wasRunning = useRef(false);

  const [pinned, setPinned] = useState<BackgroundTaskState[] | null>(null);
  const live = useMemo(() => chipTasks(tasks, seen, Date.now()), [tasks, seen]);
  // While the popover is open it keeps what was shown on opening: looking marks tasks as seen,
  // and that must not pull the result out from under the reader.
  const shown = pinned ?? live;
  const running = shown.filter(isRunning);
  useEffect(() => {
    if (running.length > 0) wasRunning.current = true;
  }, [running.length]);

  const close = useCallback(() => {
    setOpen(false);
    setPinned(null);
  }, []);
  useClickOutside(boxRef, close);
  useEscapeClose(open, close);

  const markSeen = (): void => {
    const next: Record<string, string> = { ...seen };
    for (const task of shown)
      if (task.finishedAt && !isRunning(task)) next[task.id] = task.finishedAt;
    setSeen(next);
    writeSeen(next);
  };

  const unreadable = failed && wasRunning.current;
  if (shown.length === 0 && !unreadable) return null;

  const label = unreadable
    ? t("backgroundTasks:chip.unreadable")
    : running.length > 0
      ? t("backgroundTasks:chip.running", { count: running.length })
      : t("backgroundTasks:chip.finished", { count: shown.length });
  const done = shown.some((x) => x.status === "done") && running.length === 0;

  return (
    <div ref={boxRef} className="relative" data-testid="background-task-chip">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={t("backgroundTasks:chip.aria", { label })}
        onClick={() => {
          if (open) close();
          else {
            setPinned(live);
            setOpen(true);
            markSeen();
          }
        }}
        className="t-caption inline-flex items-center"
        style={{
          gap: "var(--ts-space-sm)",
          height: 32,
          padding: "0 var(--ts-space-md)",
          borderRadius: "var(--ts-radius-chip)",
          border: "1px solid var(--ts-border)",
          background: alpha(unreadable ? "var(--ts-warn)" : "var(--ts-accent)", 12),
          color: "var(--ts-text)",
          cursor: "pointer",
        }}
      >
        <Icon name={unreadable ? "triangle-alert" : done ? "check" : "clock"} size={14} />
        <span className="hidden lg:inline">{label}</span>
      </button>
      <span className="sr-only" role="status" aria-live="polite">
        {!running.length && done ? t("backgroundTasks:chip.doneAnnounce") : ""}
      </span>
      {open ? (
        <div
          role="dialog"
          aria-label={t("backgroundTasks:title")}
          className="absolute right-0 flex flex-col"
          style={{
            top: "calc(100% + 8px)",
            zIndex: 50,
            width: "min(360px, calc(100vw - 16px))",
            gap: "var(--ts-space-lg)",
            padding: "var(--ts-space-xl)",
            background: "var(--ts-surface)",
            border: "1px solid var(--ts-border)",
            borderRadius: "var(--ts-radius-card)",
          }}
        >
          {unreadable ? <p className="t-caption">{t("backgroundTasks:unreadable")}</p> : null}
          {shown.map((task) => (
            <div key={task.id} className="flex flex-col" style={{ gap: "var(--ts-space-xs)" }}>
              <p className="t-body" style={{ margin: 0, fontWeight: 600 }}>
                {t(`backgroundTasks:${task.titleKey}`)}
              </p>
              <p className="t-caption" style={{ margin: 0 }}>
                {t(`backgroundTasks:${copyKeyOf(task)}.what`)}
              </p>
              {isRunning(task) ? (
                <TaskProgress task={task} />
              ) : (
                <p className="t-caption" style={{ margin: 0 }}>
                  {t(`backgroundTasks:status.${task.status}`)}
                </p>
              )}
            </div>
          ))}
          <Link
            to={BACKGROUND_TASKS_PATH}
            onClick={close}
            className="t-caption"
            style={{ color: "var(--ts-accent)" }}
          >
            {t("backgroundTasks:chip.openPage")}
          </Link>
        </div>
      ) : null}
    </div>
  );
}
