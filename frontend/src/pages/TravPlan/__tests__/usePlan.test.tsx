import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { PlanView } from "../../../lib/api/travplan";
import { usePlan } from "../usePlan";
import { planFixture, deferred } from "./planFixture";
const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  write: vi.fn(),
  poll: vi.fn(),
  t: (key: string) => key,
}));
vi.mock("../../../lib/api/travplan", () => ({
  travplanApi: { get: mocks.get, write: mocks.write, poll: mocks.poll },
}));
vi.mock("../../../hooks/useTranslation", () => ({ useTranslation: () => ({ t: mocks.t }) }));
beforeEach(() => {
  mocks.get.mockReset();
  mocks.write.mockReset();
  mocks.poll.mockReset();
});
describe("travel-plan request lifecycle", () => {
  it("does not replace the next trip with a late response for the previous one", async () => {
    const old = deferred<PlanView>();
    const next = planFixture("trip-two");
    mocks.get.mockReturnValueOnce(old.promise).mockResolvedValueOnce(next);
    const { result, rerender } = renderHook(({ id }) => usePlan(id), {
      initialProps: { id: "trip-one" },
    });
    rerender({ id: "trip-two" });
    await waitFor(() => expect(result.current.plan).toEqual(next));
    await act(async () => old.resolve(planFixture()));
    expect(result.current.plan).toEqual(next);
  });
  it("sends one write while a save is pending and accepts its new revision", async () => {
    const plan = planFixture();
    const saved = planFixture("trip-one", 2);
    const pending = deferred<PlanView>();
    mocks.get.mockResolvedValue(plan);
    mocks.write.mockReturnValue(pending.promise);
    const { result } = renderHook(() => usePlan("trip-one"));
    await waitFor(() => expect(result.current.plan).toEqual(plan));
    let first!: Promise<boolean>;
    act(() => {
      first = result.current.mutate({ type: "handover" });
    });
    expect(result.current.busy).toBe(true);
    let duplicate = true;
    await act(async () => {
      duplicate = await result.current.mutate({ type: "handover" });
    });
    expect(duplicate).toBe(false);
    expect(mocks.write).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve(saved);
      await first;
    });
    expect(await first).toBe(true);
    expect(result.current.plan?.revision).toBe(2);
    expect(result.current.busy).toBe(false);
  });
  it("reports a version conflict and reloads the server state without claiming a save", async () => {
    const plan = planFixture();
    const fresh = planFixture("trip-one", 3);
    mocks.get.mockResolvedValueOnce(plan).mockResolvedValueOnce(fresh);
    mocks.write.mockRejectedValue({
      response: { status: 409, data: { error: { code: "PLAN_CONFLICT" } } },
    });
    const { result } = renderHook(() => usePlan("trip-one"));
    await waitFor(() => expect(result.current.plan).toEqual(plan));
    let saved = true;
    await act(async () => {
      saved = await result.current.mutate({ type: "handover" });
    });
    expect(saved).toBe(false);
    expect(result.current.plan).toEqual(fresh);
    expect(result.current.error).toBe("errors.PLAN_CONFLICT");
    expect(result.current.busy).toBe(false);
  });
  it("reloads the shared packing list and says so when the Companion wrote it first (forgejo#398)", async () => {
    const plan = { ...planFixture(), packingRev: 2 };
    const fresh = planFixture("trip-one", 1);
    fresh.packingRev = 5;
    fresh.state.packing = [
      {
        id: "from-app",
        label: "Charger",
        category: "",
        quantity: 1,
        packed: false,
        scope: "shared",
        note: "",
        manual: true,
        ownerMemberId: null,
      },
    ];
    mocks.get.mockResolvedValueOnce(plan).mockResolvedValueOnce(fresh);
    mocks.write.mockRejectedValue({
      response: { status: 409, data: { error: { code: "PLAN_REVISION_CONFLICT" } } },
    });
    const { result } = renderHook(() => usePlan("trip-one"));
    await waitFor(() => expect(result.current.plan).toEqual(plan));
    await act(async () => {
      expect(await result.current.mutate({ type: "remove", collection: "packing", id: "x" })).toBe(
        false
      );
    });
    expect(result.current.plan?.packingRev).toBe(5);
    expect(result.current.plan?.state.packing.map((p) => p.label)).toEqual(["Charger"]);
    expect(result.current.error).toBe("errors.PLAN_REVISION_CONFLICT");
  });
  it("keeps the last readable plan after a network error and allows an explicit retry", async () => {
    const plan = planFixture();
    mocks.get.mockResolvedValue(plan);
    mocks.write
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(planFixture("trip-one", 2));
    const { result } = renderHook(() => usePlan("trip-one"));
    await waitFor(() => expect(result.current.plan).toEqual(plan));
    await act(async () => {
      expect(await result.current.mutate({ type: "handover" })).toBe(false);
    });
    expect(result.current.plan).toEqual(plan);
    expect(result.current.error).toBe("errors.unknown");
    await act(async () => {
      expect(await result.current.mutate({ type: "handover" })).toBe(true);
    });
    expect(result.current.plan?.revision).toBe(2);
    expect(result.current.error).toBe("");
  });
  it("ignores a completed write after the page has unmounted", async () => {
    const plan = planFixture();
    const pending = deferred<PlanView>();
    mocks.get.mockResolvedValue(plan);
    mocks.write.mockReturnValue(pending.promise);
    const { result, unmount } = renderHook(() => usePlan("trip-one"));
    await waitFor(() => expect(result.current.plan).toEqual(plan));
    let write!: Promise<boolean>;
    act(() => {
      write = result.current.mutate({ type: "handover" });
    });
    unmount();
    pending.resolve(planFixture("trip-one", 2));
    expect(await write).toBe(false);
  });
  it("names the member who changed the plan meanwhile instead of a bare conflict", async () => {
    const plan = { ...planFixture(), self: { memberId: "me", kind: "owner", isOwner: true } };
    const fresh = {
      ...planFixture("trip-one", 3),
      lastMutation: {
        id: "m1",
        actor: { memberId: "anna", displayName: "Anna" },
        createdAt: "2026-11-02T10:00:00.000Z",
        summary: "upsert:ideas",
      },
    };
    mocks.get.mockResolvedValueOnce(plan).mockResolvedValueOnce(fresh);
    mocks.write.mockRejectedValue({
      response: { status: 409, data: { code: "PLAN_REVISION_CONFLICT" } },
    });
    const { result } = renderHook(() => usePlan("trip-one"));
    await waitFor(() => expect(result.current.plan).toEqual(plan));
    await act(async () => {
      expect(await result.current.mutate({ type: "handover" })).toBe(false);
    });
    expect(result.current.error).toBe("conflictBy");
    expect(result.current.plan).toEqual(fresh);
  });
  it("picks up another member's change on focus and says so when the plan is gone", async () => {
    const plan = planFixture();
    const theirs = planFixture("trip-one", 2);
    mocks.get.mockResolvedValue(plan);
    mocks.poll.mockResolvedValueOnce(theirs).mockResolvedValueOnce(null);
    const { result } = renderHook(() => usePlan("trip-one"));
    await waitFor(() => expect(result.current.plan).toEqual(plan));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(result.current.plan).toEqual(theirs));
    // 304: nothing changed, nothing replaced.
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(result.current.plan).toBe(theirs);
    mocks.poll.mockRejectedValueOnce({
      response: { status: 404, data: { code: "PLAN_NOT_FOUND" } },
    });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() => expect(result.current.error).toBe("errors.PLAN_NOT_FOUND"));
    // It stops asking once told.
    const calls = mocks.poll.mock.calls.length;
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(mocks.poll.mock.calls.length).toBe(calls);
  });
});
describe("a step of several writes", () => {
  const a = { type: "remove", collection: "items", id: "a" } as const,
    b = { type: "remove", collection: "items", id: "b" } as const,
    undoB = { type: "remove", collection: "items", id: "ub" } as const,
    undoA = { type: "remove", collection: "items", id: "ua" } as const;
  const unknownOp = Object.assign(new Error("400"), {
    response: { status: 400, data: { error: { code: "VALIDATION_ERROR" } } },
  });
  const start = async () => {
    const plan = planFixture();
    mocks.get.mockResolvedValue(plan);
    const hook = renderHook(() => usePlan("trip-one"));
    await waitFor(() => expect(hook.result.current.plan).toEqual(plan));
    return hook.result;
  };

  it("sends the step as one batch where the server knows it, undone by the server", async () => {
    mocks.write.mockResolvedValueOnce({ ...planFixture("trip-one", 2), lastMutationId: "m-batch" });
    const result = await start();
    let out: unknown;
    await act(async () => {
      out = await result.current.runSteps([a, b], [undoB, undoA]);
    });
    expect(out).toEqual({ ok: true, mutationId: "m-batch" });
    expect(mocks.write.mock.calls.map((c) => c[1])).toEqual([
      { type: "batch", operations: [a, b] },
    ]);
    expect(result.current.error).toBe("");
  });

  it("writes one by one on an older server, and takes back what it wrote when a write fails", async () => {
    const one = { ...planFixture("trip-one", 2), lastMutationId: "m-one" };
    const back = { ...planFixture("trip-one", 3), lastMutationId: "m-back" };
    mocks.write
      .mockRejectedValueOnce(unknownOp)
      .mockResolvedValueOnce(one)
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(back);
    const result = await start();
    let out: unknown;
    await act(async () => {
      out = await result.current.runSteps([a, b], [undoB, undoA]);
    });
    expect(out).toEqual({ ok: false });
    expect(mocks.write.mock.calls.map((c) => c[1])).toEqual([
      { type: "batch", operations: [a, b] },
      a,
      b,
      undoA,
    ]);
    expect([...result.current.quiet.current]).toEqual(["m-one", "m-back"]);
    // Once refused, the batch is not tried again on this plan.
    mocks.write.mockResolvedValue(one);
    await act(async () => {
      await result.current.runSteps([a, b], []);
    });
    expect(mocks.write.mock.calls.slice(4).map((c) => c[1])).toEqual([a, b]);
  });

  it("does not fall back when the server refuses the batch itself", async () => {
    mocks.write.mockRejectedValueOnce(
      Object.assign(new Error("400"), {
        response: { status: 400, data: { error: { code: "PLAN_BATCH_OPERATION_NOT_ALLOWED" } } },
      })
    );
    const result = await start();
    let out: unknown;
    await act(async () => {
      out = await result.current.runSteps([a, b], []);
    });
    expect(out).toEqual({ ok: false });
    expect(mocks.write).toHaveBeenCalledTimes(1);
  });
});
