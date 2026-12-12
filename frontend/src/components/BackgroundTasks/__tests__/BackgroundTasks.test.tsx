import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import * as api from "../../../lib/api/backgroundTasks";
import type { BackgroundTaskState } from "../../../lib/api/backgroundTasks";
import BackgroundTaskChip from "../BackgroundTaskChip";
import BackgroundTasksOverview from "../BackgroundTasksOverview";

const task = (over: Partial<BackgroundTaskState> = {}): BackgroundTaskState => ({
  id: "travelDayRecut",
  kind: "oneShot",
  titleKey: "tasks.travelDayRecut.title",
  status: "idle",
  progress: null,
  startedAt: null,
  finishedAt: null,
  etaSeconds: null,
  summary: null,
  actionPath: "/settings/tt-daten",
  ...over,
});
const running = task({
  status: "running",
  progress: { done: 10, total: 40 },
  etaSeconds: 3 * 3600,
  startedAt: "2026-12-11T08:00:00Z",
});
const withMock = (...answers: Array<BackgroundTaskState[] | Error>) => {
  const fn = vi.spyOn(api, "fetchBackgroundTasks");
  for (const a of answers) {
    if (a instanceof Error) fn.mockRejectedValueOnce(a);
    else fn.mockResolvedValueOnce(a);
  }
  return fn;
};
const wrap = (ui: JSX.Element) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe("the Hintergrundaufgaben page", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("reads a finished re-cut as 'fertig · 32 Tage geändert' with its dates and a link", async () => {
    withMock([
      task({
        status: "done",
        summary: { daysChanged: 32 },
        startedAt: "2026-12-10T08:00:00Z",
        finishedAt: "2026-12-10T09:00:00Z",
      }),
    ]);
    wrap(<BackgroundTasksOverview />);
    const line = await screen.findByTestId("background-task-line");
    expect(line.textContent).toBe(
      "backgroundTasks:status.done · backgroundTasks:summary.daysChanged"
    );
    expect(screen.getByRole("link", { name: "backgroundTasks:detail" })).toHaveAttribute(
      "href",
      "/settings/tt-daten"
    );
  });

  it("draws the progress bar, step and remaining time of a running task", async () => {
    withMock([running]);
    wrap(<BackgroundTasksOverview />);
    const bar = await screen.findByRole("progressbar");
    expect(bar).toHaveAttribute("aria-valuenow", "25");
    expect(screen.getByText("backgroundTasks:progress")).toBeInTheDocument();
    expect(screen.getByText("backgroundTasks:eta.remaining")).toBeInTheDocument();
  });

  it("an endpoint error is shown as a calm, visible notice, not as an empty list", async () => {
    withMock(new Error("network"));
    wrap(<BackgroundTasksOverview />);
    expect(await screen.findByTestId("background-tasks-unreadable")).toBeInTheDocument();
    expect(screen.queryByText("backgroundTasks:empty")).not.toBeInTheDocument();
  });
});

describe("the header chip", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("is absent when nothing runs and nothing finished unseen", async () => {
    const fn = withMock([task()]);
    wrap(<BackgroundTaskChip />);
    await waitFor(() => expect(fn).toHaveBeenCalled());
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("is a named button; its popover shows title, bar, step and a link to the page", async () => {
    withMock([running]);
    wrap(<BackgroundTaskChip />);
    const button = await screen.findByRole("button", { name: "backgroundTasks:chip.aria" });
    fireEvent.click(button);
    expect(screen.getByText("backgroundTasks:tasks.travelDayRecut.title")).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "25");
    expect(screen.getByRole("link", { name: "backgroundTasks:chip.openPage" })).toHaveAttribute(
      "href",
      "/settings/hintergrund"
    );
  });

  it("a finished task stays until it was looked at, then it is gone after a reload", async () => {
    const finished = task({ status: "done", finishedAt: new Date().toISOString() });
    withMock([finished], [finished]);
    wrap(<BackgroundTaskChip />);
    fireEvent.click(await screen.findByRole("button", { name: "backgroundTasks:chip.aria" }));
    cleanup();
    wrap(<BackgroundTaskChip />);
    await waitFor(() => expect(api.fetchBackgroundTasks).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("when the state cannot be read while a task ran, the chip stays and says so calmly", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      withMock([running], new Error("down"));
      wrap(<BackgroundTaskChip />);
      await screen.findByRole("button");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(31_000);
      });
      const button = await screen.findByRole("button");
      expect(button.getAttribute("aria-label")).toBe("backgroundTasks:chip.aria");
      fireEvent.click(button);
      expect(await screen.findByText("backgroundTasks:unreadable")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("opening a finished task keeps its popover readable instead of hiding the chip", async () => {
    withMock([task({ status: "done", finishedAt: new Date().toISOString() })]);
    wrap(<BackgroundTaskChip />);
    fireEvent.click(await screen.findByRole("button", { name: "backgroundTasks:chip.aria" }));
    expect(screen.getByText("backgroundTasks:tasks.travelDayRecut.title")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "backgroundTasks:chip.openPage" })).toBeInTheDocument();
  });

  it("a task the server could not read stays in the chip as a failure, never vanishes", async () => {
    withMock([task({ status: "failed", summary: { reason: "unreadable" } })]);
    wrap(<BackgroundTaskChip />);
    expect(await screen.findByRole("button")).toBeInTheDocument();
  });
});
