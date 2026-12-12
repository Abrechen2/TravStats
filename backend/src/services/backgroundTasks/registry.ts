import logger from "../../utils/logger";

/**
 * The registry behind "Hintergrundaufgaben": every one-off or recurring job that runs without the
 * user watching registers a provider here, and `GET /api/v1/background-tasks` asks each one for
 * the calling account's state. A provider READS stored state (a database row, the job registry);
 * it never starts or advances the work, so the page may be opened as often as it likes.
 */

export type BackgroundTaskStatus =
  | "idle"
  | "pending"
  | "running"
  | "done"
  | "failed"
  | "needsConfirmation";

export interface BackgroundTaskState {
  id: string;
  kind: "oneShot" | "recurring";
  /** i18n key (web namespace `backgroundTasks`) of the task's title. */
  titleKey: string;
  status: BackgroundTaskStatus;
  progress: { done: number; total: number } | null;
  startedAt: string | null;
  finishedAt: string | null;
  /** Remaining seconds, from the observed rate; null while it cannot be told. */
  etaSeconds: number | null;
  /** Counts and facts the web words itself (`daysChanged: 32`); never prose. */
  summary: Record<string, number | string> | null;
  /** The settings address of the task's detail, or null. */
  actionPath: string | null;
}

export interface BackgroundTaskContext {
  userId: string;
  isAdmin: boolean;
  now: Date;
}

export interface BackgroundTaskProvider {
  id: string;
  /** Instance-wide tasks are listed for admins only. */
  adminOnly?: boolean;
  read: (ctx: BackgroundTaskContext) => Promise<BackgroundTaskState | null>;
}

const providers = new Map<string, BackgroundTaskProvider>();

export function registerBackgroundTask(provider: BackgroundTaskProvider): void {
  providers.set(provider.id, provider);
}

/** Test seam. */
export function unregisterBackgroundTask(id: string): void {
  providers.delete(id);
}

/** An empty state of a task, so a provider only names what differs. */
export function taskState(
  base: Pick<BackgroundTaskState, "id" | "kind" | "titleKey"> & Partial<BackgroundTaskState>
): BackgroundTaskState {
  return {
    status: "idle",
    progress: null,
    startedAt: null,
    finishedAt: null,
    etaSeconds: null,
    summary: null,
    actionPath: null,
    ...base,
  };
}

/** Seconds left at the rate seen so far; null before the first unit or without a start. */
export function etaFromRate(
  startedAt: Date | null,
  done: number,
  total: number,
  now: Date
): number | null {
  if (!startedAt || done <= 0 || total <= 0) return null;
  if (done >= total) return 0;
  const elapsedMs = now.getTime() - startedAt.getTime();
  if (elapsedMs <= 0) return null;
  return Math.round(((total - done) * (elapsedMs / done)) / 1000);
}

/**
 * Every task the account can see. A provider that throws is NOT left out: its task reads
 * `failed`, so a broken reader shows itself instead of looking like "nothing running".
 */
export async function listBackgroundTasks(
  ctx: BackgroundTaskContext
): Promise<BackgroundTaskState[]> {
  const out: BackgroundTaskState[] = [];
  for (const provider of providers.values()) {
    if (provider.adminOnly && !ctx.isAdmin) continue;
    try {
      const state = await provider.read(ctx);
      if (state) out.push(state);
    } catch (error) {
      logger.warn({
        operation: "backgroundTasks.providerFailed",
        provider: provider.id,
        errorName: error instanceof Error ? error.name : "unknown",
      });
      out.push(
        taskState({
          id: provider.id,
          kind: "oneShot",
          titleKey: `tasks.${provider.id}.title`,
          status: "failed",
          summary: { reason: "unreadable" },
        })
      );
    }
  }
  return out;
}
