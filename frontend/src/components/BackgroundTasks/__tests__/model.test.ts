import { describe, expect, it } from "vitest";
import type { BackgroundTaskState } from "../../../lib/api/backgroundTasks";
import { chipTasks, etaPart, percentOf, pollDelay, POLL_IDLE_MS, POLL_RUNNING_MS } from "../model";

const task = (over: Partial<BackgroundTaskState> = {}): BackgroundTaskState => ({
  id: "t",
  kind: "oneShot",
  titleKey: "tasks.t.title",
  status: "idle",
  progress: null,
  startedAt: null,
  finishedAt: null,
  etaSeconds: null,
  summary: null,
  actionPath: null,
  ...over,
});
const NOW = Date.parse("2026-12-11T12:00:00Z");

describe("background task model", () => {
  it("polls every 30 s while something runs and every 5 min otherwise", () => {
    expect(pollDelay([task({ status: "running" })])).toBe(POLL_RUNNING_MS);
    expect(pollDelay([task({ status: "done" })])).toBe(POLL_IDLE_MS);
    expect(pollDelay([])).toBe(POLL_IDLE_MS);
  });

  it("shows the chip for a running task and a fresh unseen result, not for old, seen or idle ones", () => {
    const fresh = task({ id: "a", status: "done", finishedAt: "2026-12-11T10:00:00Z" });
    const old = task({ id: "b", status: "done", finishedAt: "2026-12-09T10:00:00Z" });
    const seen = task({ id: "c", status: "done", finishedAt: "2026-12-11T09:00:00Z" });
    const running = task({ id: "d", status: "running" });
    const idle = task({ id: "e" });
    const pending = task({ id: "f", status: "pending" });
    const ids = chipTasks([fresh, old, seen, running, idle, pending], { c: seen.finishedAt! }, NOW)
      .map((x) => x.id)
      .sort();
    expect(ids).toEqual(["a", "d"]);
  });

  it("a failed task is shown like a finished one, never dropped", () => {
    const failed = task({ status: "failed", finishedAt: "2026-12-11T11:00:00Z" });
    expect(chipTasks([failed], {}, NOW)).toHaveLength(1);
  });

  it("counts percent and names the remaining time in the unit a person says", () => {
    expect(percentOf(task({ progress: { done: 1, total: 3 } }))).toBe(33);
    expect(percentOf(task({ progress: { done: 0, total: 0 } }))).toBeNull();
    expect(etaPart(null)).toBeNull();
    expect(etaPart(20)).toEqual({ unit: "lessThanMinute" });
    expect(etaPart(15 * 60)).toEqual({ unit: "minutes", count: 15 });
    expect(etaPart(3 * 3600)).toEqual({ unit: "hours", count: 3 });
  });
});
