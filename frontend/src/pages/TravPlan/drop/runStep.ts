import type { PlanOperation } from "../../../lib/api/travplan";
import { toast } from "../../../store/toastStore";
import type { StepResult } from "../usePlan";

interface Deps {
  runSteps: (ops: PlanOperation[], undo: PlanOperation[]) => Promise<StepResult>;
  /** The plan's revision right now. */
  revision: () => number | null;
  /** A save in flight: the undo waits. */
  busy: () => boolean;
  /** The plan moved on since the step: say so instead of writing stale rows back. */
  onStale: () => void;
}

/**
 * Several writes as one step with one toast. When the server took the step as one mutation, its
 * own undo takes it back (and refuses once it is no longer the latest). Otherwise the captured
 * inverse is written, but only while the plan is still at the revision the step left it at: after
 * another change those rows are stale and writing them would undo that change too.
 */
export function makeRunStep({ runSteps, revision, busy, onStale }: Deps) {
  return async (step: { ops: PlanOperation[]; undo: PlanOperation[] }, label: string) => {
    const result = await runSteps(step.ops, step.undo);
    if (!result.ok) return false;
    const server = result.mutationId;
    if (!server && !step.undo.length) {
      toast.success(label);
      return true;
    }
    const after = revision();
    toast.undoable({
      label,
      onUndo: () => {
        if (busy()) return false;
        if (revision() !== after) {
          onStale();
          return;
        }
        void runSteps(server ? [{ type: "undo", mutationId: server }] : step.undo, []);
      },
    });
    return true;
  };
}
