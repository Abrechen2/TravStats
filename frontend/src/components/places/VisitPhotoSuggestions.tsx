import { useState } from "react";
import OverflowMenu, { type OverflowEntry } from "../ui/OverflowMenu";
import type { JSX } from "react";

import { useTranslation } from "../../hooks/useTranslation";
import { logger } from "../../lib/logger";
import {
  clearVisitPhotoRefusals,
  getVisitPhotoSuggestions,
  refuseVisitPhotoSuggestions,
  linkVisitPhotoSuggestions,
  listVisitPhotos,
  type PhotoProvider,
  type VisitPhotoSuggestion,
  type VisitPhotoSuggestions as Suggestions,
} from "../../lib/api/places";
import { PhotoChoosePanel } from "../common/PhotoChoosePanel";
import { useToastStore } from "../../store/toastStore";
import type { PlaceVisitPhoto } from "../../types/placeList";
import { EnlargeCorner } from "../common/photoViewer/EnlargeButton";
import { usePhotoViewer } from "../common/photoViewer/usePhotoViewer";
import { largeUrl, sourceOf, type ViewerPhoto } from "../common/photoViewer/viewerPhoto";
import { Icon } from "../ui/Icon";
import { reportPageError } from "../../store/pageErrorStore";

interface Props {
  visitId: string;
  /** Hands the visit's photos, after a link, to the strip above. */
  onLinked: (photos: PlaceVisitPhoto[]) => void;
}

const PROVIDERS: PhotoProvider[] = ["immich", "photoprism"];
type PickGroup = { tripPhotoIds: string[]; assetIds: string[]; provider: PhotoProvider };

const keyOf = (s: { kind: string; id: string; provider?: string }): string =>
  `${s.kind}:${s.provider ?? ""}:${s.id}`;

/**
 * Every suggested picture and video in one viewer, in the strip's order, so enlarging one steps
 * through all of them (it used to open the one tile alone). A video plays its original through
 * the same ownership-checked proxy its thumbnail came from.
 */
export function viewerItems(suggestions: readonly VisitPhotoSuggestion[]): ViewerPhoto[] {
  return suggestions.map((s) => ({
    id: keyOf(s),
    url: largeUrl(s.url),
    takenAt: s.takenAt,
    source: s.kind === "library" ? sourceOf(s.provider ?? "immich") : "upload",
    video: s.mediaType === "video" ? largeUrl(s.url, "original") : null,
  }));
}

/**
 * "Fotos aus deiner Reise" — photographs of the visit's day taken near the
 * place, from the user's trips and their photo library (package 9, item 2).
 *
 * Asked for on a click, never on mount: a place page lists every visit, and
 * each question may search the photo library for a whole day. The user picks;
 * a pick becomes a LINK, and the server checks every id again before it
 * writes one.
 */
export function VisitPhotoSuggestions({ visitId, onLinked }: Props): JSX.Element {
  const { t } = useTranslation(["places"]);
  const addToast = useToastStore((s) => s.addToast);
  const [result, setResult] = useState<Suggestions | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const viewer = usePhotoViewer();

  const load = async (): Promise<void> => {
    setBusy(true);
    try {
      setResult(await getVisitPhotoSuggestions(visitId));
      setPicked(new Set());
    } catch (err: unknown) {
      logger.error("VisitPhotoSuggestions: load failed", err);
      reportPageError(t("places:photos.suggest.loadFailed"));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (key: string): void => {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  // One request per photo source: an asset id is only unique within its source.
  const picks = (): PickGroup[] => {
    if (!result) return [];
    const chosen = result.suggestions.filter((s) => picked.has(keyOf(s)));
    const trip = chosen.filter((s) => s.kind === "trip").map((s) => s.id);
    return PROVIDERS.map((provider, i) => ({
      tripPhotoIds: i === 0 ? trip : [],
      assetIds: chosen
        .filter((s) => s.kind === "library" && (s.provider ?? "immich") === provider)
        .map((s) => s.id),
      provider,
    })).filter((g) => g.tripPhotoIds.length + g.assetIds.length > 0);
  };

  // "Nicht diese": the server remembers the refusal per visit; the tiles leave
  // the list only after it said so, so a failed call never looks like a refusal.
  const refuse = async (): Promise<void> => {
    const groups = picks();
    if (!result || groups.length === 0) return;
    setBusy(true);
    try {
      let refused = 0;
      for (const group of groups) {
        refused += (await refuseVisitPhotoSuggestions(visitId, group)).refused;
      }
      addToast("success", t("places:photos.suggest.refused", { count: refused }));
      setResult({
        ...result,
        suggestions: result.suggestions.filter((s) => !picked.has(keyOf(s))),
      });
      setPicked(new Set());
    } catch (err: unknown) {
      logger.error("VisitPhotoSuggestions: refuse failed", err);
      reportPageError(t("places:photos.suggest.refuseFailed"));
    } finally {
      setBusy(false);
    }
  };

  const undoRefusals = async (): Promise<void> => {
    setBusy(true);
    try {
      await clearVisitPhotoRefusals(visitId);
      addToast("success", t("places:photos.suggest.undone"));
      setResult(await getVisitPhotoSuggestions(visitId));
      setPicked(new Set());
    } catch (err: unknown) {
      logger.error("VisitPhotoSuggestions: undo refusals failed", err);
      reportPageError(t("places:photos.suggest.undoFailed"));
    } finally {
      setBusy(false);
    }
  };

  const link = async (): Promise<void> => {
    if (!result) return;
    setBusy(true);
    try {
      let linked = 0;
      for (const group of picks()) {
        linked += (await linkVisitPhotoSuggestions(visitId, group)).linked;
      }
      onLinked(await listVisitPhotos(visitId));
      addToast("success", t("places:photos.suggest.linked", { count: linked }));
      setResult({
        ...result,
        suggestions: result.suggestions.filter((s) => !picked.has(keyOf(s))),
      });
      setPicked(new Set());
    } catch (err: unknown) {
      logger.error("VisitPhotoSuggestions: link failed", err);
      reportPageError(t("places:photos.suggest.linkFailed"));
    } finally {
      setBusy(false);
    }
  };

  if (choosing) {
    return (
      <PhotoChoosePanel
        target={{ type: "visit", visitId }}
        onSaved={() => void listVisitPhotos(visitId).then(onLinked)}
        onClose={() => setChoosing(false)}
      />
    );
  }
  // The suggestion search, the library picker and "undo refusals" are rare: one ⋯ (owner,
  // 2026-11-22). The suggested tiles and their link / refuse buttons stay in view.
  const menu = (extra: OverflowEntry[]): JSX.Element => (
    <div className="flex justify-end">
      <OverflowMenu
        label={t("places:photos.suggest.menuLabel")}
        testId={`visit-photos-menu-${visitId}`}
        entries={[
          ...extra,
          {
            key: "choose",
            testId: `visit-photos-choose-${visitId}`,
            label: t("places:photos.suggest.choose"),
            onSelect: () => setChoosing(true),
          },
        ]}
      />
    </div>
  );

  if (result === null) {
    return menu([
      {
        key: "open",
        testId: `visit-photos-open-${visitId}`,
        label: busy ? t("places:photos.suggest.loading") : t("places:photos.suggest.open"),
        disabled: busy,
        onSelect: () => void load(),
      },
    ]);
  }

  // One source failing is shown even while the other answered.
  const libraryDown = Object.values(result.sources ?? { all: result.library }).some(
    (state) => state !== "ok" && state !== "notConfigured"
  );
  return (
    <div className="mt-1 flex flex-col gap-2">
      {result.day === null ? (
        <p className="t-caption">{t("places:photos.suggest.undated")}</p>
      ) : result.suggestions.length === 0 ? (
        <p className="t-caption">{t("places:photos.suggest.none")}</p>
      ) : (
        <>
          {viewer.viewer}
          <div
            className="flex flex-wrap gap-2"
            role="group"
            aria-label={t("places:photos.suggest.title")}
          >
            {result.suggestions.map((s, index) => (
              <SuggestionTile
                key={keyOf(s)}
                url={s.url}
                video={s.mediaType === "video"}
                videoLabel={t("places:photos.suggest.video")}
                onEnlarge={() => viewer.open(viewerItems(result.suggestions), index)}
                alt={t(`places:photos.suggest.alt.${s.kind}`)}
                distance={t("places:photos.suggest.distanceShort", { metres: s.distanceM })}
                picked={picked.has(keyOf(s))}
                onToggle={() => toggle(keyOf(s))}
              />
            ))}
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => void link()}
              disabled={busy || picked.size === 0}
              className="self-start rounded-md px-3 py-1 text-xs font-medium bg-(--accent) text-(--bg-base) disabled:opacity-50"
            >
              {t("places:photos.suggest.link", { count: picked.size })}
            </button>
            <button
              type="button"
              onClick={() => void refuse()}
              disabled={busy || picked.size === 0}
              className="self-start rounded-md px-3 py-1 text-xs disabled:opacity-50"
              style={{ color: "var(--text-muted)", border: "1px solid var(--color-border)" }}
            >
              {t("places:photos.suggest.refuse")}
            </button>
          </div>
        </>
      )}
      {libraryDown && <p className="t-caption">{t("places:photos.suggest.libraryDown")}</p>}
      {menu(
        result.day !== null
          ? [
              {
                key: "undo",
                testId: `visit-photos-undo-${visitId}`,
                label: t("places:photos.suggest.undo"),
                disabled: busy,
                onSelect: () => void undoRefusals(),
              },
            ]
          : []
      )}
    </div>
  );
}

interface TileProps {
  url: string;
  /** A video: the thumbnail carries a play badge. */
  video: boolean;
  videoLabel: string;
  onEnlarge: () => void;
  alt: string;
  /** How far from the place it was taken — shown under the picture, not in a tooltip. */
  distance: string;
  picked: boolean;
  onToggle: () => void;
}

function SuggestionTile({
  url,
  video,
  videoLabel,
  onEnlarge,
  alt,
  distance,
  picked,
  onToggle,
}: TileProps): JSX.Element {
  // The distance used to be a `title` — hover only, so an iPad never showed
  // it (forgejo#249). It is visible text now, and part of the button's name.
  return (
    <span
      className="relative inline-block"
      data-testid={video ? "photo-suggestion-video" : undefined}
    >
      <button
        type="button"
        aria-pressed={picked}
        onClick={onToggle}
        className="flex flex-col items-center"
        style={{
          padding: 0,
          borderRadius: 6,
          border: picked ? "2px solid var(--accent)" : "1px solid var(--color-border)",
          opacity: picked ? 1 : 0.75,
          cursor: "pointer",
        }}
      >
        <img
          src={url}
          alt={alt}
          width={56}
          height={56}
          loading="lazy"
          style={{ width: 56, height: 56, objectFit: "cover", borderRadius: 5, display: "block" }}
        />
        {video && (
          <span
            role="img"
            aria-label={videoLabel}
            className="absolute flex items-center justify-center rounded-full"
            style={{
              top: 16,
              left: "50%",
              width: 24,
              height: 24,
              transform: "translateX(-50%)",
              background: "rgba(0, 0, 0, 0.6)",
              color: "#fff",
            }}
          >
            <Icon name="play" size={14} />
          </span>
        )}
        <span className="text-[10px] leading-4" style={{ color: "var(--text-muted)" }}>
          {distance}
        </span>
      </button>
      <EnlargeCorner onOpen={onEnlarge} />
    </span>
  );
}
