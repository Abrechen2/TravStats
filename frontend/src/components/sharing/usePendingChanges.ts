import { useEffect, useState } from "react";

import { sharingApi } from "../../lib/api/sharing";
import { logger } from "../../lib/logger";
import type { PendingItem } from "../../types/sharingPending";
import { originHost } from "./remoteLinkRow";

/** Open changes of one trip held for the reader's confirmation, per sender (`GET /sharing/pending`). */
export function usePendingChanges(
  tripId: string,
  revision: number,
  enabled: boolean
): PendingItem[] {
  const [loaded, setLoaded] = useState<{ tripId: string; items: PendingItem[] } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    void (async () => {
      try {
        const items = await sharingApi.listPending();
        if (!cancelled) setLoaded({ tripId, items: items.filter((i) => i.tripId === tripId) });
      } catch (error) {
        // The badge is an extra; the inbox itself says when it cannot load.
        logger.warn("Failed to load the trip's pending changes:", error);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tripId, revision, enabled]);
  return enabled && loaded?.tripId === tripId ? loaded.items : [];
}

/** How many undecided changes this person sent for the trip. */
export function pendingCountFor(
  items: readonly PendingItem[],
  person: { displayName: string; origin: string }
): number {
  return items
    .filter(
      (i) =>
        i.decidedAt === null &&
        i.remoteActor !== null &&
        i.remoteActor.displayName.trim().toLowerCase() ===
          person.displayName.trim().toLowerCase() &&
        originHost(i.remoteActor.origin).toLowerCase() === originHost(person.origin).toLowerCase()
    )
    .reduce((n, i) => n + i.changes.length, 0);
}
