import { describe, it, expect, vi, afterEach } from "vitest";
import { act } from "@testing-library/react";
import { makeRunStep } from "../runStep";
import { useToastStore } from "../../../../store/toastStore";

afterEach(() => useToastStore.getState().clearToasts());

const ops = [{ type: "remove", collection: "items", id: "a" } as const];
const undo = [{ type: "remove", collection: "items", id: "u" } as const];

describe("makeRunStep", () => {
  it("offers one undo that writes the step's inverse", async () => {
    const runSteps = vi.fn().mockResolvedValue({ ok: true, mutationId: null });
    const run = makeRunStep({ runSteps, revision: () => 4, busy: () => false, onStale: vi.fn() });
    expect(await run({ ops, undo }, "Done")).toBe(true);
    const [shown] = useToastStore.getState().toasts;
    act(() => void shown.undo?.onUndo());
    expect(runSteps).toHaveBeenLastCalledWith(undo, []);
  });

  it("refuses an undo after the plan moved on, and says so", async () => {
    const runSteps = vi.fn().mockResolvedValue({ ok: true, mutationId: null });
    let rev = 4;
    const onStale = vi.fn();
    const run = makeRunStep({ runSteps, revision: () => rev, busy: () => false, onStale });
    await run({ ops, undo }, "Done");
    rev = 5;
    act(() => void useToastStore.getState().toasts[0].undo?.onUndo());
    expect(onStale).toHaveBeenCalled();
    expect(runSteps).toHaveBeenCalledTimes(1);
  });

  it("keeps the undo on offer while a save is in flight", async () => {
    const runSteps = vi.fn().mockResolvedValue({ ok: true, mutationId: null });
    const run = makeRunStep({ runSteps, revision: () => 4, busy: () => true, onStale: vi.fn() });
    await run({ ops, undo }, "Done");
    expect(useToastStore.getState().toasts[0].undo?.onUndo()).toBe(false);
  });

  it("undoes a step the server took as one mutation through the server's undo", async () => {
    const runSteps = vi.fn().mockResolvedValue({ ok: true, mutationId: "m-1" });
    const run = makeRunStep({ runSteps, revision: () => 4, busy: () => false, onStale: vi.fn() });
    await run({ ops, undo: [] }, "Done");
    act(() => void useToastStore.getState().toasts[0].undo?.onUndo());
    expect(runSteps).toHaveBeenLastCalledWith([{ type: "undo", mutationId: "m-1" }], []);
  });
});
