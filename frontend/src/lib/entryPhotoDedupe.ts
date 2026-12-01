import type { EntryPhotoLink } from "./api/entryPhotos";

/** Two captures within this many ms are the same shutter press (mirror of the server's dedupe). */
export const SAME_CAPTURE_MS = 2000;

const takenMs = (p: Pick<EntryPhotoLink, "takenAt">): number | null => {
  if (!p.takenAt) return null;
  const ms = Date.parse(p.takenAt);
  return Number.isNaN(ms) ? null : ms;
};

/**
 * The Immich links that show a picture PhotoPrism also has. PhotoPrism is the source of truth and
 * Immich its subset (owner, 2026-11-26), so the picture is shown once, from PhotoPrism. The same
 * rule as `backend/.../photoLinking/dedupe.ts`; a stored link carries no pixel size, so capture
 * time decides. A link without a capture time is never a duplicate: nothing can be said of it.
 */
export function immichDuplicatesOf<T extends EntryPhotoLink>(photos: readonly T[]): T[] {
  const prism = photos.flatMap((p) => {
    const ms = p.provider === "photoprism" ? takenMs(p) : null;
    return ms === null ? [] : [ms];
  });
  return photos.filter((p) => {
    if (p.provider !== "immich") return false;
    const ms = takenMs(p);
    return ms !== null && prism.some((x) => Math.abs(x - ms) <= SAME_CAPTURE_MS);
  });
}

/** The links to show: one per picture. */
export function dedupeEntryPhotos<T extends EntryPhotoLink>(photos: readonly T[]): T[] {
  const hidden = new Set(immichDuplicatesOf(photos).map((p) => p.id));
  return photos.filter((p) => !hidden.has(p.id));
}

/**
 * The hidden Immich twins of a PhotoPrism link. Removing the visible picture removes them too;
 * otherwise the twin would surface in its place, as a photo the user just took away.
 */
export function immichTwinsOf<T extends EntryPhotoLink>(photo: T, photos: readonly T[]): T[] {
  const ms = photo.provider === "photoprism" ? takenMs(photo) : null;
  if (ms === null) return [];
  return immichDuplicatesOf(photos).filter(
    (p) => Math.abs((takenMs(p) ?? Infinity) - ms) <= SAME_CAPTURE_MS
  );
}
