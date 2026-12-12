import type { BackgroundTaskState } from "../../lib/api/backgroundTasks";

/** A finished task stays in the header for this long, unless it was looked at. */
export const FINISHED_VISIBLE_MS = 24 * 60 * 60 * 1000;
export const POLL_RUNNING_MS = 30 * 1000;
export const POLL_IDLE_MS = 5 * 60 * 1000;

export const isRunning = (task: BackgroundTaskState): boolean => task.status === "running";

/** How long to wait before asking again: often while something runs, rarely otherwise. */
export function pollDelay(tasks: readonly BackgroundTaskState[]): number {
  return tasks.some(isRunning) ? POLL_RUNNING_MS : POLL_IDLE_MS;
}

/** Whole percent, 0 to 100; null when the task does not count its work. */
export function percentOf(task: BackgroundTaskState): number | null {
  const p = task.progress;
  if (!p || p.total <= 0) return null;
  return Math.max(0, Math.min(100, Math.floor((p.done / p.total) * 100)));
}

/** Seen marks: task id to the `finishedAt` the person has looked at. */
export type SeenMarks = Readonly<Record<string, string>>;

/**
 * The tasks the header chip speaks for: those running, those waiting for the person, and those
 * that finished (or failed) within 24 h and have not been looked at since.
 */
export function chipTasks(
  tasks: readonly BackgroundTaskState[],
  seen: SeenMarks,
  now: number
): BackgroundTaskState[] {
  return tasks.filter((task) => {
    if (task.status === "running" || task.status === "needsConfirmation") return true;
    if (task.status !== "done" && task.status !== "failed") return false;
    // A failure without an end time is a task the server could not read: say so, never hide it.
    if (!task.finishedAt) return task.status === "failed";
    const age = now - Date.parse(task.finishedAt);
    return age <= FINISHED_VISIBLE_MS && seen[task.id] !== task.finishedAt;
  });
}

export type EtaPart = { unit: "hours" | "minutes"; count: number } | { unit: "lessThanMinute" };

/** The remaining time in the unit a person would say; null while it cannot be told. */
export function etaPart(etaSeconds: number | null): EtaPart | null {
  if (etaSeconds === null || etaSeconds < 0) return null;
  if (etaSeconds < 60) return { unit: "lessThanMinute" };
  const minutes = Math.round(etaSeconds / 60);
  if (minutes < 90) return { unit: "minutes", count: minutes };
  return { unit: "hours", count: Math.round(etaSeconds / 3600) };
}

/** The task's key in the copy: `tasks.<id>` is the id of the title key's group. */
export function copyKeyOf(task: BackgroundTaskState): string {
  return task.titleKey.replace(/\.title$/, "");
}
