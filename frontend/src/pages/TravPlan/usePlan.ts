import { useCallback, useEffect, useRef, useState } from "react";
import { travplanApi, type PlanOperation, type PlanView } from "../../lib/api/travplan";
import { useTranslation } from "../../hooks/useTranslation";
/** How often a visible plan page looks for other members' changes. */
export const POLL_MS = 30_000;
/** The server's cap on one batch. */
export const MAX_BATCH = 10;
/** `mutationId`: the step is one mutation, and the server's undo takes all of it back. */
export type StepResult = { ok: false } | { ok: true; mutationId: string | null };
/**
 * An older server's answer to `batch`: a 400 from request validation, not one of the plan's own
 * refusals (those carry a `PLAN_` code, `PLAN_BATCH_OPERATION_NOT_ALLOWED` among them).
 */
export function batchUnknown(cause: unknown): boolean {
  const res = (
    cause as { response?: { status?: number; data?: { code?: string; error?: { code?: string } } } }
  )?.response;
  const code = res?.data?.error?.code ?? res?.data?.code ?? "";
  return res?.status === 400 && !code.startsWith("PLAN_");
}
export function usePlan(tripId: string | undefined) {
  const [plan, setPlan] = useState<PlanView | null>(null),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const planRef = useRef(plan);
  planRef.current = plan;
  const mounted = useRef(true),
    pending = useRef(false),
    generation = useRef(0);
  const { t } = useTranslation("travplan");
  const message = useCallback(
    (cause: unknown) => {
      const code = (cause as { response?: { data?: { error?: { code?: string }; code?: string } } })
        ?.response?.data;
      const key = typeof code?.error?.code === "string" ? code.error.code : code?.code || "unknown";
      return t("errors." + key, { defaultValue: t("errors.unknown") });
    },
    [t]
  );
  const gone = useRef(false);
  const refresh = useCallback(async () => {
    if (!tripId) {
      setLoading(false);
      return;
    }
    const request = ++generation.current;
    setLoading(true);
    try {
      const next = await travplanApi.get(tripId);
      if (mounted.current && request === generation.current) {
        planRef.current = next;
        setPlan(next);
        setError("");
      }
    } catch (cause) {
      if (mounted.current && request === generation.current) setError(message(cause));
    } finally {
      if (mounted.current && request === generation.current) setLoading(false);
    }
  }, [tripId, message]);
  useEffect(() => {
    mounted.current = true;
    setPlan(null);
    void refresh();
    return () => {
      mounted.current = false;
      // eslint-disable-next-line react-hooks/exhaustive-deps -- generation is a counter; the cleanup must bump its current value
      generation.current++;
    };
  }, [refresh]);
  /**
   * One write. `silent` names a failure the caller handles itself (an older server that does not
   * know an operation): it is not shown and the plan is not re-read for it.
   */
  const send = useCallback(
    async (operation: PlanOperation, silent?: (cause: unknown) => boolean) => {
      const current = planRef.current,
        request = generation.current;
      if (!current || pending.current) return false;
      pending.current = true;
      setBusy(true);
      setError("");
      try {
        const next = await travplanApi.write(current, operation);
        if (mounted.current && request === generation.current) {
          planRef.current = next;
          setPlan(next);
        }
        return mounted.current && request === generation.current;
      } catch (cause) {
        if (silent?.(cause)) return false;
        if (mounted.current && request === generation.current) {
          setError(message(cause));
          if ((cause as { response?: { status?: number } }).response?.status === 409) {
            try {
              const fresh = await travplanApi.get(current.tripId);
              if (request === generation.current) {
                planRef.current = fresh;
                setPlan(fresh);
                // Somebody else changed the plan meanwhile: say who. The form keeps the edit.
                const by = fresh.lastMutation?.actor;
                if (by && by.memberId !== current.self?.memberId)
                  setError(t("conflictBy", { name: by.displayName }));
              }
            } catch {
              /* Keep the last readable state. */
            }
          }
        }
        return false;
      } finally {
        pending.current = false;
        if (mounted.current) setBusy(false);
      }
    },
    [message, t]
  );
  const mutate = useCallback((operation: PlanOperation) => send(operation), [send]);
  /** Mutation ids written as part of a step: the step shows its own undo, not one per write. */
  const quiet = useRef(new Set<string>());
  /** Learnt from the server's answer: false once it refused `batch` as an unknown operation. */
  const batchKnown = useRef<boolean | null>(null);
  /**
   * Several writes as one step. A server that knows `batch` (2.8.0-rc.54) takes them as one
   * mutation, so its own undo takes the whole step back (`mutationId`). An older one gets them one
   * by one; `undo` is then their inverse in reverse order (undo[i] takes back ops[n-1-i]), and a
   * step that fails half-way takes back what it wrote.
   */
  const runSteps = useCallback(
    async (ops: PlanOperation[], undo: PlanOperation[]): Promise<StepResult> => {
      const write = async (op: PlanOperation, silent?: (cause: unknown) => boolean) => {
        const ok = await send(op, silent),
          id = planRef.current?.lastMutationId ?? null;
        if (ok && id) quiet.current.add(id);
        return ok ? { ok: true as const, id } : { ok: false as const };
      };
      if (ops.length === 1) {
        const one = await write(ops[0]);
        return one.ok ? { ok: true, mutationId: one.id } : { ok: false };
      }
      if (ops.length <= MAX_BATCH && batchKnown.current !== false) {
        let unknown = false;
        const batch = await write({ type: "batch", operations: ops }, (cause) => {
          unknown = batchUnknown(cause);
          return unknown;
        });
        if (batch.ok) {
          batchKnown.current = true;
          return { ok: true, mutationId: batch.id };
        }
        if (!unknown) return { ok: false };
        batchKnown.current = false;
      }
      let done = 0;
      for (const op of ops) {
        if (!(await write(op)).ok) break;
        done++;
      }
      if (done === ops.length) return { ok: true, mutationId: null };
      for (const op of undo.slice(undo.length - done)) if (!(await write(op)).ok) break;
      return { ok: false };
    },
    [send]
  );
  // Other members write to the same plan: look again on focus and every 30 s while visible
  // (ETag = revision, 304 when unchanged). Never while a write of our own is in flight.
  useEffect(() => {
    if (!tripId) return;
    gone.current = false;
    const tick = async () => {
      const held = planRef.current,
        request = generation.current;
      if (!held || gone.current || pending.current || document.visibilityState !== "visible")
        return;
      try {
        const next = await travplanApi.poll(held);
        if (
          next &&
          mounted.current &&
          request === generation.current &&
          !pending.current &&
          planRef.current === held
        ) {
          planRef.current = next;
          setPlan(next);
        }
      } catch (cause) {
        const status = (cause as { response?: { status?: number } }).response?.status;
        // Deleted, removed or consent withdrawn: say so once and stop asking. A network blip
        // keeps the last readable plan and tries again at the next tick.
        if (status === 404 || status === 403) {
          gone.current = true;
          if (mounted.current && request === generation.current) setError(message(cause));
        }
      }
    };
    const timer = window.setInterval(() => void tick(), POLL_MS);
    window.addEventListener("focus", tick);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", tick);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [tripId, message]);
  return {
    plan,
    setPlan,
    loading,
    busy,
    error,
    setError,
    refresh,
    mutate,
    runSteps,
    quiet,
    /** The revision of the plan as last written or read, without waiting for a render. */
    revision: useCallback(() => planRef.current?.revision ?? null, []),
    message,
  };
}
