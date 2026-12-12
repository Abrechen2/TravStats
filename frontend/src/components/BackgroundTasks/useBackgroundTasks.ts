import { useCallback, useEffect, useRef, useState } from "react";
import { fetchBackgroundTasks, type BackgroundTaskState } from "../../lib/api/backgroundTasks";
import { logger } from "../../lib/logger";
import { pollDelay } from "./model";

/**
 * The account's background tasks, read every 30 s while one runs and every 5 min otherwise. A
 * failed read keeps the last answer and says `failed` — never an empty list that reads as "all quiet".
 */
export function useBackgroundTasks(): {
  tasks: BackgroundTaskState[];
  loaded: boolean;
  failed: boolean;
  reload: () => void;
} {
  const [tasks, setTasks] = useState<BackgroundTaskState[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const last = useRef<BackgroundTaskState[]>([]);

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const run = async (): Promise<void> => {
      try {
        const next = await fetchBackgroundTasks();
        if (!live) return;
        last.current = next;
        setTasks(next);
        setFailed(false);
      } catch (error: unknown) {
        logger.warn("Background tasks: could not read the state", error);
        if (!live) return;
        setFailed(true);
      }
      if (!live) return;
      setLoaded(true);
      timer = setTimeout(() => void run(), pollDelay(last.current));
    };
    void run();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [epoch]);

  const reload = useCallback(() => setEpoch((n) => n + 1), []);
  return { tasks, loaded, failed, reload };
}
