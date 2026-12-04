import { Link } from "react-router-dom";
import { useTranslation } from "../../../hooks/useTranslation";
import type { TripSuggestionList } from "../../../types/tripSuggestion";
import StayScanSection from "../../Settings/location/StayScanSection";
import Button from "../../ui/Button";
import { Card } from "../../ui/Card";
import EmptyState from "../../ui/EmptyState";
import BulkUpdatesBar from "./BulkUpdatesBar";
import PhotoScanPanel from "./PhotoScanPanel";
import type { InboxSource } from "./model";

const TRIPS = "dataQuality:inbox.tripSuggestions";

/** Each kind's own "nothing waiting" copy — the one the old per-kind tab printed. */
const EMPTY: Record<Exclude<InboxSource, "photos">, { title: string; description: string }> = {
  review: {
    title: "dataQuality:inbox.review.empty.title",
    description: "dataQuality:inbox.review.empty.description",
  },
  trips: { title: `${TRIPS}.empty.title`, description: `${TRIPS}.empty.description` },
  updates: {
    title: "pendingUpdates:empty.title",
    description: "pendingUpdates:empty.description",
  },
  dawarich: { title: "trips:dawarichStays.title", description: "trips:dawarichStays.empty" },
  location: {
    title: "dataQuality:inbox.workspace.location.emptyTitle",
    description: "dataQuality:inbox.workspace.location.emptyDescription",
  },
};

/**
 * What belongs to one kind of item rather than to one card: its description,
 * its own controls (the photo and GPS scans), the trip engine's caveats, and —
 * once the kind has loaded and holds nothing — its own empty state.
 *
 * `empty` is only ever a measured empty: the caller passes it after the kind
 * loaded without failing, so a failed load never reads as "nothing to do".
 */
export default function SourcePanel({
  source,
  empty,
  proposalInfo,
  reload,
  updateIds = [],
  showAll = false,
  onShowAll,
}: {
  source: InboxSource | "all";
  empty: boolean;
  proposalInfo: TripSuggestionList | null;
  reload: () => Promise<void>;
  /** The flight updates currently shown; the bulk bar acts on exactly these. */
  updateIds?: string[];
  /** "Alle anzeigen" (owner 2026-12-05): every trip suggestion is loaded, not only the open ones. */
  showAll?: boolean;
  onShowAll?: (all: boolean) => void;
}) {
  const { t, i18n } = useTranslation(["dataQuality", "pendingUpdates", "trips"]);
  const showTripNotes = (source === "all" || source === "trips") && proposalInfo;
  return (
    <div className="space-y-3">
      {source === "trips" && <p className="t-caption">{t(`${TRIPS}.description`)}</p>}
      {source === "updates" && (
        <p className="t-caption">{t("dataQuality:inbox.flightUpdates.description")}</p>
      )}
      {source === "updates" && <BulkUpdatesBar ids={updateIds} reload={reload} />}
      {source === "dawarich" && <StayScanSection onScanned={() => void reload()} />}
      {showTripNotes && proposalInfo.home === "missing" && (
        <p role="status" className="t-caption text-(--ts-warn)">
          {t(`${TRIPS}.home.missing`)}{" "}
          <Link className="underline" to="/settings/reisearten#homeAirport">
            {t(`${TRIPS}.home.link`)}
          </Link>
        </p>
      )}
      {showTripNotes && proposalInfo.home === "estimated" && (
        <p className="t-caption">{t(`${TRIPS}.home.estimated`)}</p>
      )}
      {showTripNotes && (
        <TripSetNote
          info={proposalInfo}
          showAll={showAll}
          onShowAll={onShowAll}
          language={i18n.language}
        />
      )}
      {showTripNotes && proposalInfo.truncated && (
        <p className="t-caption">{t(`${TRIPS}.truncated`)}</p>
      )}
      {source === "photos" && <PhotoScanPanel empty={empty} onScanned={reload} />}
      {empty && source !== "photos" && source !== "all" && (
        <Card flush>
          <EmptyState
            kind="pending"
            title={t(EMPTY[source].title)}
            description={t(EMPTY[source].description)}
          />
        </Card>
      )}
    </div>
  );
}

/** "3 von 32 offen · Alle anzeigen", or — everything loaded — the count by month. */
function TripSetNote({
  info,
  showAll,
  onShowAll,
  language,
}: {
  info: TripSuggestionList;
  showAll: boolean;
  onShowAll?: (all: boolean) => void;
  language: string;
}) {
  const { t } = useTranslation(["dataQuality"]);
  const older = info.older ?? 0;
  if (showAll) {
    const months = monthCounts(info.suggestions.map((s) => s.startDay));
    const label = new Intl.DateTimeFormat(language, {
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    });
    return (
      <div className="space-y-1" data-testid="trip-set-note">
        <p className="t-caption">
          {t(`${TRIPS}.allShown`, { count: info.suggestions.length })}{" "}
          {onShowAll && <Button onClick={() => onShowAll(false)}>{t(`${TRIPS}.showOpen`)}</Button>}
        </p>
        {months.length > 1 && (
          <p className="t-caption">
            {t(`${TRIPS}.byMonth`)}:{" "}
            {months
              .map(([m, n]) => `${label.format(new Date(`${m}-01T00:00:00Z`))} ${n}`)
              .join(" · ")}
          </p>
        )}
      </div>
    );
  }
  const hiddenCount = info.total - info.suggestions.length + older;
  if (hiddenCount <= 0) return null;
  return (
    <div className="space-y-1" data-testid="trip-set-note">
      {info.total > info.suggestions.length && (
        <p className="t-caption">
          {t(`${TRIPS}.capped`, { shown: info.suggestions.length, total: info.total })}
        </p>
      )}
      {older > 0 && <p className="t-caption">{t(`${TRIPS}.olderNote`, { count: older })}</p>}
      {onShowAll && (
        <Button onClick={() => onShowAll(true)}>
          {t(`${TRIPS}.showAll`, { count: info.total + older })}
        </Button>
      )}
    </div>
  );
}

/** Newest month first, with how many suggestions start in it. */
export function monthCounts(days: readonly string[]): [string, number][] {
  const by = new Map<string, number>();
  for (const d of days) by.set(d.slice(0, 7), (by.get(d.slice(0, 7)) ?? 0) + 1);
  return [...by.entries()].sort((a, b) => b[0].localeCompare(a[0]));
}
