import { useCallback, useEffect, useRef, useState } from "react";

export const UNDO_MS = 5_000;

/**
 * An answer given by one tap, held back so it can be taken back. Nothing is sent before the delay
 * ends; a card that goes away first sends it at once, so an answer is never lost to navigation.
 */
export function useUndoableAnswer(delayMs: number = UNDO_MS) {
  const [pending, setPending] = useState<string | null>(null);
  const run = useRef<(() => void) | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const take = useCallback(() => {
    window.clearTimeout(timer.current);
    const held = run.current;
    run.current = null;
    return held;
  }, []);
  const queue = useCallback(
    (label: string, send: () => void) => {
      take();
      run.current = send;
      setPending(label);
      timer.current = window.setTimeout(() => {
        setPending(null);
        take()?.();
      }, delayMs);
    },
    [delayMs, take]
  );
  const undo = useCallback(() => {
    take();
    setPending(null);
  }, [take]);
  useEffect(() => () => take()?.(), [take]);
  return { pending, queue, undo };
}
