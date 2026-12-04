import { useCallback, useEffect, useState } from "react";
import { useAuthStore } from "../../../store/authStore";
import { useSuggestionSwitchesStore } from "../../../store/suggestionSwitchesStore";
import { calendarSourcesApi } from "../../../lib/api/calendarSources";
import { externalServicesApi } from "../../../lib/api/externalServices";
import { mailIntakeApi } from "../../../lib/api/mailIntake";
import { fetchReadiness } from "../../../lib/api/readiness";
import { listPendingCounts } from "../../../lib/api/smartLists";
import { suggestionPluginsApi } from "../../../lib/api/suggestionPlugins";
import { tripSuggestionsApi } from "../../../lib/api/tripSuggestions";
import { logger } from "../../../lib/logger";
import { useSectionConditions } from "../../../pages/Settings/useSectionConditions";
import type { Read, SourcesFacts } from "./sourcesModel";

type Loaded = Omit<SourcesFacts, "switches" | "travTrackHeld" | "locationSourceHeld" | "isAdmin">;

/** One read; a failure is logged and kept as "unreadable", never as "nothing there". */
async function read<T>(what: string, load: () => Promise<T>): Promise<Read<T>> {
  try {
    return { ok: true, value: await load() };
  } catch (error: unknown) {
    logger.warn(`Sources overview: could not read ${what}`, error);
    return { ok: false };
  }
}

async function loadAll(): Promise<Loaded> {
  const [calendar, calendarRules, mail, plugins, services, readiness, trips, chainsPending] =
    await Promise.all([
      read("calendar sources", () => calendarSourcesApi.list()),
      read("calendar rules", async () => (await calendarSourcesApi.rules()).length),
      read("mail intake", () => mailIntakeApi.status()),
      read("suggestion plugins", () => suggestionPluginsApi.list()),
      read("external services", () => externalServicesApi.accountOverview()),
      read("readiness", async () => (await fetchReadiness()).items),
      read("trip suggestions", async () => {
        const list = await tripSuggestionsApi.list();
        return { workSetup: list.workSetup, disabled: list.disabled };
      }),
      read("chain confirmations", async () =>
        Object.values(await listPendingCounts()).reduce((sum, n) => sum + n, 0)
      ),
    ]);
  return { calendar, calendarRules, mail, plugins, services, readiness, trips, chainsPending };
}

/** The facts of the board: loaded once, again on `reload` (after the guided setup). */
export function useSourcesFacts(): {
  facts: SourcesFacts | null;
  reload: () => void;
} {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [epoch, setEpoch] = useState(0);
  const conditions = useSectionConditions();
  const isAdmin = useAuthStore((s) => s.user?.isAdmin ?? false);
  const trips = useSuggestionSwitchesStore((s) => s.trips);
  const tripPurposes = useSuggestionSwitchesStore((s) => s.tripPurposes);
  const stays = useSuggestionSwitchesStore((s) => s.stays);
  const journeySuggestions = useSuggestionSwitchesStore((s) => s.journeySuggestions);

  useEffect(() => {
    let live = true;
    // Never rejects: every read settles itself as ok or unreadable.
    const run = async (): Promise<void> => {
      const value = await loadAll();
      if (live) setLoaded(value);
    };
    void run();
    return () => {
      live = false;
    };
  }, [epoch]);

  const reload = useCallback(() => setEpoch((n) => n + 1), []);
  if (!loaded) return { facts: null, reload };
  return {
    facts: {
      ...loaded,
      switches: { trips, tripPurposes, stays, journeySuggestions },
      travTrackHeld: conditions.travTrackHeld === true,
      locationSourceHeld: conditions.locationSourceHeld === true,
      isAdmin,
    },
    reload,
  };
}
