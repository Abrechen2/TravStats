import { useCallback, useEffect, useRef, useState } from "react";

import { useIsDemoAccount } from "../../hooks/useIsDemoAccount";
import { useTranslation } from "../../hooks/useTranslation";
import { sharingApi } from "../../lib/api/sharing";
import { logger } from "../../lib/logger";
import { reportPageError } from "../../store/pageErrorStore";
import { useToastStore } from "../../store/toastStore";
import { useTripSharingStore } from "../../store/tripSharingStore";
import { sharingErrorKey } from "./sharingCopy";

export interface TripLink {
  /** The share group the trip is linked through; null when it is not linked. */
  groupId: string | null;
  /** The link state could not be read: the menu says so instead of silently offering nothing. */
  loadFailed: boolean;
  busy: boolean;
  /** "Fehlende Einträge nachholen": send again what one side of the linked trip lacks. */
  resync: () => Promise<void>;
  /** "Nur Verknüpfung lösen": the reader's copy stays, changes stop travelling. */
  unlink: () => Promise<boolean>;
}

/**
 * The trip's link to other copies, for the head's "Mehr" menu: whether the trip is linked, and the
 * two actions that used to sit as buttons in the sharing dialog. Every failure is named, never hidden.
 */
export function useTripLink(tripId: string, onChanged: () => void): TripLink {
  const { t } = useTranslation(["sharing"]);
  const isSharedDemo = useIsDemoAccount();
  const addToast = useToastStore((s) => s.addToast);
  const revision = useTripSharingStore((s) => s.revision[tripId] ?? 0);
  const bump = useTripSharingStore((s) => s.bump);
  const [loaded, setLoaded] = useState<{ tripId: string; groupId: string | null } | null>(null);
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);

  useEffect(() => {
    if (isSharedDemo) return;
    const request = ++latest.current;
    void (async () => {
      try {
        const view = await sharingApi.tripSharing(tripId);
        if (request !== latest.current) return;
        setLoaded({ tripId, groupId: view.groupId });
        setFailedFor(null);
      } catch (error) {
        if (request !== latest.current) return;
        logger.error("Failed to load the trip's link state:", error);
        setFailedFor(tripId);
      }
    })();
  }, [tripId, revision, isSharedDemo]);

  const done = useCallback((): void => {
    bump(tripId);
    onChanged();
  }, [bump, tripId, onChanged]);

  const resync = async (): Promise<void> => {
    setBusy(true);
    try {
      const result = await sharingApi.resyncTrip(tripId);
      const notes: string[] = [];
      // Entries held for another member's confirmation were sent all the same.
      const sent = result.remote.reduce((n, r) => n + r.sent, result.held);
      const requested = result.remote.reduce((n, r) => n + r.requested, 0);
      const withheld = result.remote.reduce((n, r) => n + r.withheld, result.withheld);
      const moved = result.copied + result.proposed + sent + requested;
      addToast(
        "success",
        moved === 0 && withheld === 0
          ? t("sharing:trip.resyncNothing")
          : t("sharing:trip.resyncDone", {
              copied: result.copied,
              sent,
              requested,
              proposed: result.proposed,
            })
      );
      if (withheld > 0) {
        logger.warn("Resync withheld entries:", withheld);
        notes.push(t("sharing:trip.resyncWithheld", { count: withheld }));
      }
      for (const r of result.remote) {
        if (r.status === "unreachable" || r.status === "notMember") {
          logger.warn("Resync did not reach the other server:", r.origin, r.status);
          notes.push(t("sharing:trip.resyncUnreachable", { name: r.displayName }));
        } else if (r.status === "unsupported") {
          logger.warn("The other server cannot resync yet:", r.origin);
          notes.push(t("sharing:trip.resyncUnsupported", { name: r.displayName }));
        }
      }
      // A toast is for success only: what the other side could not do stays on the page.
      if (notes.length > 0) reportPageError(notes.join(" "));
      done();
    } catch (error) {
      logger.error("Failed to resync linked trip:", error);
      reportPageError(t(sharingErrorKey(error, "sharing:trip.errors.resyncFailed")));
    } finally {
      setBusy(false);
    }
  };

  const unlink = async (): Promise<boolean> => {
    setBusy(true);
    try {
      await sharingApi.leaveGroup(tripId);
      addToast("success", t("sharing:trip.left"));
      done();
      return true;
    } catch (error) {
      logger.error("Failed to leave share group:", error);
      reportPageError(t(sharingErrorKey(error, "sharing:trip.errors.leaveFailed")));
      return false;
    } finally {
      setBusy(false);
    }
  };

  return {
    groupId: !isSharedDemo && loaded?.tripId === tripId ? loaded.groupId : null,
    loadFailed: failedFor === tripId,
    busy,
    resync,
    unlink,
  };
}
