import { useState } from "react";
import { travplanApi } from "../../../lib/api/travplan";
import type { PlanCtx } from "../planContext";
import { UseCancelledError, withUseConsent } from "../../../lib/api/serviceUse";
import { useServiceUseConfirm } from "../../../components/ExternalServices/useServiceUseConfirm";

/** Both route views use the same user-initiated lookup and provider confirmation. */
export function useStageRouting({ plan, setPlan, onError }: PlanCtx) {
  const confirm = useServiceUseConfirm();
  const [routing, setRouting] = useState<string | null>(null);
  async function recalc(stageId: string) {
    setRouting(stageId);
    try {
      // A router that cannot answer returns the plan with its reason recorded and the stored
      // figures untouched; only a failed request lands in the catch.
      setPlan(
        await withUseConsent(
          (confirmation) => travplanApi.routeStage(plan, stageId, confirmation),
          confirm.ask
        )
      );
    } catch (cause) {
      if (!(cause instanceof UseCancelledError)) onError(cause);
    } finally {
      setRouting(null);
    }
  }
  return { routing, recalc, dialog: confirm.dialog };
}
