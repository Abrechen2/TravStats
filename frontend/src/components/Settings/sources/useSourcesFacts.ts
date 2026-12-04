import { useCallback, useEffect, useState } from "react";
import { useAuthStore } from "../../../store/authStore";
import { useSuggestionSwitchesStore } from "../../../store/suggestionSwitchesStore";
import { fetchSourcesOverview, type SourcesOverview } from "../../../lib/api/sources";
import { logger } from "../../../lib/logger";
import type { SourcesFacts } from "./sourcesModel";

type Load = { kind: "loading" } | { kind: "failed" } | { kind: "ok"; overview: SourcesOverview };

/**
 * The board's facts: ONE read of `GET /sources/overview` (phase 2), again on
 * `reload`. A failed read is its own state — the page says so in the error colour
 * — never an empty board. The switches come from the live store, so the guided
 * setup plans from what the account has just saved.
 */
export function useSourcesFacts(): {
  facts: SourcesFacts | null;
  failed: boolean;
  reload: () => void;
} {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [epoch, setEpoch] = useState(0);
  const isAdmin = useAuthStore((s) => s.user?.isAdmin ?? false);
  const trips = useSuggestionSwitchesStore((s) => s.trips);
  const tripPurposes = useSuggestionSwitchesStore((s) => s.tripPurposes);
  const stays = useSuggestionSwitchesStore((s) => s.stays);
  const journeySuggestions = useSuggestionSwitchesStore((s) => s.journeySuggestions);

  useEffect(() => {
    let live = true;
    const run = async (): Promise<void> => {
      try {
        const overview = await fetchSourcesOverview();
        if (live) setLoad({ kind: "ok", overview });
      } catch (error: unknown) {
        logger.warn("Sources overview: could not read the board", error);
        if (live) setLoad({ kind: "failed" });
      }
    };
    void run();
    return () => {
      live = false;
    };
  }, [epoch]);

  const reload = useCallback(() => setEpoch((n) => n + 1), []);
  if (load.kind !== "ok") return { facts: null, failed: load.kind === "failed", reload };
  return {
    facts: {
      overview: load.overview,
      switches: { trips, tripPurposes, stays, journeySuggestions },
      isAdmin,
    },
    failed: false,
    reload,
  };
}
