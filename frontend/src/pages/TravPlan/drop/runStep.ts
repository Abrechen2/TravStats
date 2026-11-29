import type { PlanOperation } from "../../../lib/api/travplan";
import { toast } from "../../../store/toastStore";

interface Deps {
  runSteps: (ops: PlanOperation[], undo: PlanOperation[]) => Promise<boolean>;
  /** The plan's revision right now. */
  revision: () => number | null;
  /** A save in flight: the undo waits. */
  busy: () => boolean;
  /** The plan moved on since the step: say so instead of writing stale rows back. */
  onStale: () => void;
}

/**
 * Several writes as one step with one toast. Its undo writes the captured rows back only while the
 * plan is still at the revision the step left it at; after another change those rows are stale and
 * writing them would undo that change too.
 */
export function makeRunStep({ runSteps, revision, busy, onStale }: Deps) {
  return async (step: { ops: PlanOperation[]; undo: PlanOperation[] }, label: string) => {
    if (!(await runSteps(step.ops, step.undo))) return false;
    if (!step.undo.length) {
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
        void runSteps(step.undo, []);
      },
    });
    return true;
  };
}
