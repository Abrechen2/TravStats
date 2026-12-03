import { useState } from "react";
import { useTranslation } from "../../hooks/useTranslation";
import OverflowMenu from "../ui/OverflowMenu";
import ConfirmModal from "../ui/ConfirmModal";
import { DELETE_BUTTON_CLASS } from "../../lib/deleteConfirm";
import { formatInProfileZone } from "../../lib/profileInstant";
import type { TourTrackMeta } from "../../types/tour";
import Toggletip from "../ui/Toggletip";
import { JitterNote } from "../tracks/JitterNote";

interface Props {
  tracks: TourTrackMeta[];
  /** Initial list fetch in flight. Mutually exclusive with `loadError`. */
  loading: boolean;
  /** The list fetch failed — DISTINCT from `tracks.length === 0`. A count of
   *  zero next to a failed request is a lie the user cannot see through, so
   *  this never collapses into the empty state. */
  loadError: boolean;
  onRetry: () => void;
  uploading: boolean;
  onUpload: (file: File) => void;
  onDelete: (track: TourTrackMeta) => void;
  /** Saves the recording as a GPX file (2.7) — absent where there is no page to host it. */
  onDownload?: (track: TourTrackMeta) => void;
  pulling: boolean;
  /** Whether a Dawarich connection is configured and usable right now.
   *  Gates the "pull from Dawarich" button the same way `routingAvailable`
   *  gates `TourLegList`'s "routed" option — never offer a control whose
   *  only possible outcome is an error. */
  dawarichAvailable: boolean;
  onPullDawarich: () => void;
  /** Opens the Strava picker; absent when Strava is not connected (2.7). */
  onImportStrava?: () => void;
}

function formatDistanceKm(value: number): string {
  return value.toLocaleString("de-DE", { maximumFractionDigits: 1 });
}

function formatWindow(startedAt: string, endedAt: string, timesKnown = true): string {
  // A recording with no times of its own has a day, not a span.
  if (!timesKnown) {
    return formatInProfileZone(startedAt, "de-DE", {
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
    });
  }
  const opts: Intl.DateTimeFormatOptions = {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  };
  // A recorded window carries no zone of its own: the profile clock (ADR 0002 Q1).
  const start = formatInProfileZone(startedAt, "de-DE", opts);
  const end = formatInProfileZone(endedAt, "de-DE", opts);
  return `${start} – ${end}`;
}

/**
 * Recorded tracks for one tour route section (phase 3b, task 8): upload a
 * GPX, pull a window from Dawarich, list what is there with its measured
 * facts, delete one. Fully controlled, no state of its own — the same
 * "caller owns the data, this renders it" shape `TourStopAssigner` and
 * `TourLegList` already follow, so the page is the one place a track list
 * reload and the leg list's coverage gating (`TourLegList`'s `track` option)
 * stay in sync.
 *
 * Three distinct states, never collapsed: `loading` (initial fetch),
 * `loadError` (the fetch failed — NOT the same as an empty list), and the
 * empty list itself (an honest zero, shown only once loading has actually
 * succeeded).
 *
 * "No state of its own" is about the DATA. The delete confirmation below is
 * the one exception and is not data: which row a dialog is open over belongs
 * to the dialog. Until the data-integrity audit of 2026-09-19 (finding 4) the
 * delete link called `onDelete` on the first click, and for a track uploaded
 * as a GPX file that click destroyed the only copy — the server stores the
 * parsed points, not the file. Every other delete in this tree asks first.
 */
export default function TourTrackList({
  tracks,
  loading,
  loadError,
  onRetry,
  uploading,
  onUpload,
  onDelete,
  onDownload,
  pulling,
  dawarichAvailable,
  onPullDawarich,
  onImportStrava,
}: Props): JSX.Element {
  const { t } = useTranslation("trips");
  const [pendingDelete, setPendingDelete] = useState<TourTrackMeta | null>(null);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <label
          className={`rounded-sm border border-(--color-border) px-3 py-1.5 text-xs hover:bg-(--bg-surface) ${
            uploading ? "opacity-40" : "cursor-pointer"
          }`}
        >
          {uploading ? t("trips:tours.tracks.uploading") : t("trips:tours.tracks.uploadLabel")}
          <input
            type="file"
            // GPX, and since 2.7 the watch formats: TCX and FIT (Garmin, Wahoo,
            // Coros …). The server decides the format by the bytes.
            accept=".gpx,.tcx,.fit"
            className="sr-only"
            disabled={uploading}
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onUpload(file);
              // Clear it, so re-selecting the SAME file after fixing it still fires.
              e.target.value = "";
            }}
          />
        </label>
        <button
          type="button"
          disabled={pulling || !dawarichAvailable}
          title={dawarichAvailable ? undefined : t("trips:tours.tracks.dawarich.unavailableReason")}
          className="rounded-sm border border-(--color-border) px-3 py-1.5 text-xs hover:bg-(--bg-surface) disabled:opacity-40"
          onClick={onPullDawarich}
        >
          {pulling
            ? t("trips:tours.tracks.dawarich.pulling")
            : t("trips:tours.tracks.dawarich.pullLabel")}
        </button>
        {onImportStrava && (
          <button
            type="button"
            className="rounded-sm border border-(--color-border) px-3 py-1.5 text-xs hover:bg-(--bg-surface)"
            onClick={onImportStrava}
          >
            {t("roadtrips:strava.importButton")}
          </button>
        )}
        {!dawarichAvailable && (
          <span className="text-xs text-(--text-muted)">
            {t("trips:tours.tracks.dawarich.unavailableReason")}
          </span>
        )}
      </div>
      {/* Komoot has no public API (checked 2026-09-24): its tours come in as
          the GPX file Komoot itself exports. */}
      <p className="text-xs text-(--text-muted)">{t("roadtrips:komootHint")}</p>

      {loading && <p className="text-sm text-(--text-muted)">{t("trips:tours.tracks.loading")}</p>}

      {!loading && loadError && (
        <div className="text-sm text-rose-400">
          <p>{t("trips:tours.tracks.loadError")}</p>
          <button type="button" className="mt-1 underline text-sm" onClick={onRetry}>
            {t("common:buttons.retry")}
          </button>
        </div>
      )}

      {!loading && !loadError && tracks.length === 0 && (
        <p className="text-sm text-(--text-muted)">{t("trips:tours.tracks.empty")}</p>
      )}

      {!loading && !loadError && tracks.length > 0 && (
        <ul className="space-y-2">
          {tracks.map((track) => (
            <li
              key={track.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-(--color-border) p-3 text-sm"
            >
              <span className="min-w-0 flex-1 truncate">
                {formatWindow(track.startedAt, track.endedAt, track.timesKnown)}
              </span>
              <span className="rounded-sm bg-(--bg-surface) px-1.5 py-0.5 text-xs">
                {t(`trips:tours.tracks.source.${track.source}`)}
              </span>
              {track.truncated && (
                <Toggletip
                  content={t("trips:tours.tracks.truncatedReason")}
                  triggerClassName="rounded-sm bg-amber-900/40 px-1.5 py-0.5 text-xs text-amber-400"
                >
                  {t("trips:tours.tracks.truncated")}
                </Toggletip>
              )}
              <span className="text-(--text-muted)">
                {t("trips:tours.tracks.pointCount", { count: track.pointCount })}
              </span>
              <span className="text-(--text-muted)">{formatDistanceKm(track.distanceKm)} km</span>
              <JitterNote
                jitterDropped={track.jitterDropped}
                className="t-caption basis-full order-last"
              />
              {track.ascentM !== null && (
                <span className="text-(--text-muted)">↑ {Math.round(track.ascentM)} m</span>
              )}
              <OverflowMenu
                label={t("trips:tours.tracks.menuLabel")}
                entries={[
                  ...(onDownload
                    ? [
                        {
                          key: "download",
                          label: t("roadtrips:trackArchive.downloadOne"),
                          onSelect: () => onDownload(track),
                        },
                      ]
                    : []),
                  {
                    key: "delete",
                    label: t("trips:tours.tracks.deleteLabel"),
                    danger: true,
                    onSelect: () => setPendingDelete(track),
                  },
                ]}
              />
            </li>
          ))}
        </ul>
      )}

      {pendingDelete && (
        <ConfirmModal
          isOpen
          onClose={() => setPendingDelete(null)}
          onConfirm={() => {
            const track = pendingDelete;
            setPendingDelete(null);
            onDelete(track);
          }}
          title={t("trips:tours.tracks.deleteConfirm.title")}
          // The window and the point count, because a list of tracks is a list
          // of time spans — "Track löschen?" over four of them names nothing.
          message={t("trips:tours.tracks.deleteConfirm.message", {
            window: formatWindow(
              pendingDelete.startedAt,
              pendingDelete.endedAt,
              pendingDelete.timesKnown
            ),
            count: pendingDelete.pointCount,
          })}
          confirmText={t("trips:tours.tracks.deleteConfirm.confirm")}
          confirmButtonClass={DELETE_BUTTON_CLASS}
        />
      )}
    </div>
  );
}
