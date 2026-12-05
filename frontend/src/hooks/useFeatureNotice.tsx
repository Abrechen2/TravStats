import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import FeatureNoticeDialog from "../components/ExternalServices/FeatureNoticeDialog";
import {
  featureNoticesApi,
  type AcknowledgedNotices,
  type FeatureNoticeId,
} from "../lib/api/featureNotices";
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
/**
 * One shared copy of the acknowledged notices, so every card or section that
 * asks about the same feature agrees, loads it once, and a notice that is
 * shown by itself is shown once per page load, not once per card.
 */
let cache: AcknowledgedNotices | null = null;
let inflight: Promise<void> | null = null;
const autoShown = new Set<FeatureNoticeId>();
const listeners = new Set<() => void>();
const setCache = (next: AcknowledgedNotices) => {
  cache = next;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const snapshot = () => cache;

async function ensureLoaded(): Promise<void> {
  if (cache || inflight) return;
  inflight = (async () => {
    try {
      setCache(await featureNoticesApi.list());
    } catch (err) {
      logger.warn("Could not load the acknowledged feature notices", err);
    } finally {
      inflight = null;
    }
  })();
  await inflight;
}

/** For tests: forget what was loaded and which notices were shown by themselves. */
export function resetFeatureNoticeStore(): void {
  cache = null;
  inflight = null;
  autoShown.clear();
}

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
    try {
      setCache(await featureNoticesApi.acknowledge(id));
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
