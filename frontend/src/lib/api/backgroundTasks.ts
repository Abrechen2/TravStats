import { api } from "./client";

/**
 * "Hintergrundaufgaben": `GET /api/v1/background-tasks`. Enveloped family (ADR 0001). The server
 * owns each task's state; the web words titles, explanations and summaries from the stable keys
 * and counts (`components/BackgroundTasks/model.ts`, namespace `backgroundTasks`).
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
  titleKey: string;
  status: BackgroundTaskStatus;
  progress: { done: number; total: number } | null;
  startedAt: string | null;
  finishedAt: string | null;
  etaSeconds: number | null;
  summary: Record<string, number | string> | null;
  actionPath: string | null;
}

export async function fetchBackgroundTasks(): Promise<BackgroundTaskState[]> {
  const res = await api.get<{ success: true; data: { tasks: BackgroundTaskState[] } }>(
    "/background-tasks"
  );
  return res.data.data.tasks;
}
