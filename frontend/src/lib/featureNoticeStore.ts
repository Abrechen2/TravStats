import {
  featureNoticesApi,
  type AcknowledgedNotices,
  type FeatureNoticeId,
} from "./api/featureNotices";
import { logger } from "./logger";

/**
 * One shared copy of the acknowledged notices, so every card or section that
 * asks about the same feature agrees, loads it once, and a notice that is
 * shown by itself is shown once per page load, not once per card.
 */
let cache: AcknowledgedNotices | null = null;
let inflight: Promise<void> | null = null;
/** Bumped on every reset, so a read that started before it cannot fill the new session's cache. */
let generation = 0;
export const autoShown = new Set<FeatureNoticeId>();
const listeners = new Set<() => void>();
export const setCache = (next: AcknowledgedNotices) => {
  cache = next;
  listeners.forEach((l) => l());
};
export const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const snapshot = () => cache;

export async function ensureLoaded(): Promise<void> {
  if (cache || inflight) return;
  const mine = generation;
  const read = (async () => {
    try {
      const list = await featureNoticesApi.list();
      if (mine === generation) setCache(list);
    } catch (err) {
      logger.warn("Could not load the acknowledged feature notices", err);
    } finally {
      if (mine === generation) inflight = null;
    }
  })();
  inflight = read;
  await read;
}

/** The current session generation; an answer that outlives a reset must not be applied. */
export const currentGeneration = (): number => generation;

/**
 * Forget what was loaded and which notices were shown by themselves: on every
 * session change (logout/login is an SPA navigation, so account B must not inherit
 * account A's acknowledgements) and in tests. A read still in flight is dropped.
 */
export function resetFeatureNoticeStore(): void {
  generation += 1;
  cache = null;
  inflight = null;
  autoShown.clear();
  listeners.forEach((l) => l());
}
