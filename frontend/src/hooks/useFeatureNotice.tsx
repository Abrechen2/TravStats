import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import FeatureNoticeDialog from "../components/ExternalServices/FeatureNoticeDialog";
import { featureNoticesApi, type FeatureNoticeId } from "../lib/api/featureNotices";
import {
  autoShown,
  currentGeneration,
  ensureLoaded,
  setCache,
  snapshot,
  subscribe,
} from "../lib/featureNoticeStore";
export { resetFeatureNoticeStore } from "../lib/featureNoticeStore";
import { logger } from "../lib/logger";

type Vars = { host?: string; service?: string };

/**
 * The one-time notice of a data feature (what it reads, stores and sends),
 * confirmed once per feature per account.
 *
 * - `gate(action, vars)` runs `action` at once when the notice was
 *   acknowledged, otherwise shows the dialog first and runs `action` only after
 *   the acknowledgement was stored. Cancelling runs nothing.
 * - `activeNow`: the feature is already in use. An account that has not
 *   acknowledged yet then meets the notice once when it opens the feature's
 *   settings (no popup anywhere else); cancelling just closes it.
 * - A notice whose state could not be read never opens by itself, and `gate`
 *   shows it (an unknown state counts as not acknowledged).
 *
 * `dialog` is rendered by the caller. This is a UX step: it never replaces the
 * server-side gates or `useServiceUseConfirm`.
 */
export function useFeatureNotice(
  id: FeatureNoticeId | null,
  options: { activeNow?: boolean; vars?: Vars } = {}
): {
  gate: (action: () => void | Promise<void>, vars?: Vars, onCancel?: () => void) => void;
  dialog: ReactNode;
} {
  const known = useSyncExternalStore(subscribe, snapshot);
  const [open, setOpen] = useState<null | { mode: "gate" | "open"; vars?: Vars }>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const pending = useRef<(() => void | Promise<void>) | null>(null);
  const cancelled = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (id) void ensureLoaded();
  }, [id]);

  const acknowledged = id === null || known?.[id] !== undefined;
  const { activeNow, vars: optionVars } = options;
  useEffect(() => {
    if (id && activeNow && known && !acknowledged && !autoShown.has(id)) {
      autoShown.add(id);
      setOpen({ mode: "open", vars: optionVars });
    }
  }, [id, activeNow, known, acknowledged, optionVars]);

  const gate = useCallback(
    (action: () => void | Promise<void>, vars?: Vars, onCancel?: () => void) => {
      if (acknowledged) {
        void action();
        return;
      }
      pending.current = action;
      cancelled.current = onCancel ?? null;
      setFailed(false);
      setOpen({ mode: "gate", vars });
    },
    [acknowledged]
  );

  const close = () => {
    const onCancel = cancelled.current;
    pending.current = null;
    cancelled.current = null;
    onCancel?.();
    setOpen(null);
    setFailed(false);
  };

  const confirm = async () => {
    if (!id) return;
    setBusy(true);
    setFailed(false);
    const session = currentGeneration();
    try {
      const list = await featureNoticesApi.acknowledge(id);
      // The session changed while the request ran: it belongs to the previous account.
      if (session !== currentGeneration()) {
        setBusy(false);
        close();
        return;
      }
      setCache(list);
    } catch (err) {
      logger.error("Could not store the feature notice acknowledgement", err);
      setFailed(true);
      setBusy(false);
      return;
    }
    setBusy(false);
    const action = pending.current;
    pending.current = null;
    cancelled.current = null;
    setOpen(null);
    if (action) await action();
  };

  return {
    gate,
    dialog:
      open && id ? (
        <FeatureNoticeDialog
          id={id}
          vars={open.vars}
          confirmLabelKey={open.mode === "gate" ? "confirm" : "confirmOpen"}
          busy={busy}
          failed={failed}
          onConfirm={() => void confirm()}
          onCancel={close}
        />
      ) : null,
  };
}
