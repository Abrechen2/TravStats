import { api } from "./client";
import { waitForJob } from "./jobs";
import type {
  Place,
  PlaceInput,
  PlaceVisit,
  VisitDateSuggestion,
  VisitInput,
  PlaceListQuery,
} from "../../types/place";
import type { PlaceVisitPhoto } from "../../types/placeList";

interface Envelope<T> {
  success: boolean;
  data: T;
  meta?: { total: number; limit: number; offset: number };
}

/** The server's own per-request maximum (`placeQuerySchema`). */
const PLACE_PAGE_SIZE = 500;
/** Backstop against an endless loop if `meta.total` ever disagrees with the
 *  rows actually returned. 20 000 places is far past any real account. */
const MAX_PLACE_PAGES = 40;

/**
 * Every place matching the query — ALL of them, walked page by page.
 *
 * Paging HERE rather than in the list page, for the reason lodging learned the
 * hard way (Discord, 2026-08-09): the dashboard map, the list and the trip
 * picker all call this, and a cut-off that lives in one caller silently
 * shortens the others. A place missing from the map is invisible in a way a
 * missing table row is not.
 */
export async function listPlaces(query: PlaceListQuery = {}): Promise<Place[]> {
  const out: Place[] = [];
  let offset = query.offset ?? 0;

  for (let page = 0; page < MAX_PLACE_PAGES; page += 1) {
    const res = await api.get<Envelope<Place[]>>("/places", {
      params: { ...query, limit: query.limit ?? PLACE_PAGE_SIZE, offset },
    });
    const batch = res.data.data ?? [];
    out.push(...batch);

    const total = res.data.meta?.total ?? out.length;
    offset += batch.length;
    if (batch.length === 0 || out.length >= total) break;
  }
  return out;
}

/** ONE page of places matching `q` — a picker's search, never a walk of every page. */
export async function searchPlacesPage(q: string, limit = 20): Promise<Place[]> {
  const res = await api.get<Envelope<Place[]>>("/places", {
    params: { ...(q ? { q } : {}), limit, offset: 0 },
  });
  return res.data.data ?? [];
}

/** Total matching places without transferring them — for tab counts. */
export async function countPlaces(query: PlaceListQuery = {}): Promise<number> {
  const res = await api.get<Envelope<Place[]>>("/places", {
    params: { ...query, limit: 1, offset: 0 },
  });
  return res.data.meta?.total ?? res.data.data.length;
}

export async function getPlace(id: string): Promise<Place> {
  const res = await api.get<Envelope<Place>>(`/places/${id}`);
  return res.data.data;
}

export async function createPlace(input: PlaceInput): Promise<Place> {
  const res = await api.post<Envelope<Place>>("/places", input);
  return res.data.data;
}

export async function updatePlace(id: string, input: Partial<PlaceInput>): Promise<Place> {
  const res = await api.patch<Envelope<Place>>(`/places/${id}`, input);
  return res.data.data;
}

export async function deletePlace(id: string): Promise<void> {
  await api.delete(`/places/${id}`);
}

export async function createVisit(placeId: string, input: VisitInput): Promise<PlaceVisit> {
  const res = await api.post<Envelope<PlaceVisit>>(`/places/${placeId}/visits`, input);
  return res.data.data;
}

export async function updateVisit(visitId: string, input: VisitInput): Promise<PlaceVisit> {
  const res = await api.patch<Envelope<PlaceVisit>>(`/places/visits/${visitId}`, input);
  return res.data.data;
}

/** Dates the add-visit form can offer; `tripId` narrows them to that trip. */
export async function getVisitDateSuggestions(
  placeId: string,
  tripId: string | null
): Promise<VisitDateSuggestion[]> {
  const res = await api.get<Envelope<{ suggestions: VisitDateSuggestion[] }>>(
    `/places/${placeId}/visit-date-suggestions`,
    { params: tripId ? { tripId } : {} }
  );
  return res.data.data.suggestions;
}

export async function deleteVisit(visitId: string): Promise<void> {
  await api.delete(`/places/visits/${visitId}`);
}

// ---------------------------------------------------------------- photo proof

export async function listVisitPhotos(visitId: string): Promise<PlaceVisitPhoto[]> {
  const res = await api.get<Envelope<PlaceVisitPhoto[]>>(`/places/visits/${visitId}/photos`);
  return res.data.data;
}

/**
 * Upload proof for a visit.
 *
 * The `Content-Type` override is REQUIRED, and browser UAT is what proved it.
 * The shared axios instance sets `application/json` for every request; leaving
 * it alone here sends a multipart body under a JSON header, multer parses no
 * files, and the route answers "No photos uploaded" — a 400 that reads like a
 * server bug and is entirely a client one. Naming `multipart/form-data` lets
 * axios recognise the FormData and fill in the boundary itself. Same line the
 * trip-photo uploader carries, for the same reason.
 */
export async function uploadVisitPhotos(
  visitId: string,
  files: readonly File[]
): Promise<PlaceVisitPhoto[]> {
  const form = new FormData();
  for (const file of files) form.append("photos", file);
  const res = await api.post<Envelope<PlaceVisitPhoto[]>>(
    `/places/visits/${visitId}/photos`,
    form,
    { headers: { "Content-Type": "multipart/form-data" } }
  );
  return res.data.data;
}

/**
 * Set or clear a photo's caption.
 *
 * `PATCH …/photos/:id` was built with the photo-proof route and had no client
 * function at all — the interface only ever READ `caption` as an image's alt
 * text, so a caption could exist in the database and never be typed by anyone.
 * An empty string clears it; the route stores exactly what it is given.
 */
export async function updateVisitPhoto(
  visitId: string,
  photoId: string,
  input: { caption?: string | null; sortIdx?: number }
): Promise<PlaceVisitPhoto> {
  const res = await api.patch<Envelope<PlaceVisitPhoto>>(
    `/places/visits/${visitId}/photos/${photoId}`,
    input
  );
  return res.data.data;
}

export async function deleteVisitPhoto(visitId: string, photoId: string): Promise<void> {
  await api.delete(`/places/visits/${visitId}/photos/${photoId}`);
}

/** One photograph a visit could show; see `GET …/photo-suggestions`. */
export interface VisitPhotoSuggestion {
  kind: "trip" | "library";
  id: string;
  url: string;
  takenAt: string | null;
  distanceM: number;
  /** Photo source of a `library` suggestion (absent on older servers: Immich). */
  provider?: PhotoProvider;
  /** `video`: the url is its thumbnail and `size=original` plays it; absent on older servers. */
  mediaType?: "image" | "video";
}

export type PhotoProvider = "immich" | "photoprism";

export interface VisitPhotoSuggestions {
  day: string | null;
  suggestions: VisitPhotoSuggestion[];
  /** Each source's own answer, so one failing source is not hidden by the other. */
  sources?: Partial<Record<PhotoProvider, string>>;
  /** Whether the library was searched: `ok`, `notConfigured`, or why not. */
  library: string;
}

export async function getVisitPhotoSuggestions(visitId: string): Promise<VisitPhotoSuggestions> {
  const res = await api.get<Envelope<VisitPhotoSuggestions>>(
    `/places/visits/${visitId}/photo-suggestions`
  );
  return res.data.data;
}

/** Link picked suggestions to the visit — the server re-checks every id. */
export async function linkVisitPhotoSuggestions(
  visitId: string,
  picks: { tripPhotoIds: string[]; assetIds: string[]; provider?: PhotoProvider }
): Promise<{ linked: number; skipped: number }> {
  const res = await api.post<Envelope<{ linked: number; skipped: number }>>(
    `/places/visits/${visitId}/photo-suggestions/link`,
    picks
  );
  return res.data.data;
}

/** "Nicht diese": keep the picked suggestions from coming back for this visit. */
export async function refuseVisitPhotoSuggestions(
  visitId: string,
  picks: { tripPhotoIds: string[]; assetIds: string[]; provider?: PhotoProvider }
): Promise<{ refused: number; skipped: number }> {
  const res = await api.post<Envelope<{ refused: number; skipped: number }>>(
    `/places/visits/${visitId}/photo-suggestions/refusals`,
    picks
  );
  return res.data.data;
}

/** Undo every refusal of the visit, so the refused photographs are offered again. */
export async function clearVisitPhotoRefusals(visitId: string): Promise<void> {
  await api.delete(`/places/visits/${visitId}/photo-suggestions/refusals`);
}

/**
 * Turn the caller's visit-photo copies into Immich links. The server starts a
 * job (one Immich search per photo outlasts the request timeout); this waits
 * for its outcome and throws `JobFailedError` (code = Immich failure kind) or
 * `JobLostError`. A 409 `notConfigured` surfaces as the usual axios error.
 */
export async function linkVisitPhotosToImmich(): Promise<{ checked: number; linked: number }> {
  const res = await api.post<Envelope<{ jobId: string }>>("/places/visits/photos/immich-link");
  return waitForJob<{ checked: number; linked: number }>(res.data.data.jobId);
}

/** The account switch for automatic photo links and what the last pass found per source. */
export interface AutoLinkStatus {
  enabled: boolean;
  /** Automatic links kept per visit or entry, between `capMin` and `capMax`. */
  cap?: number;
  capMin?: number;
  capMax?: number;
  lastRun: {
    at: string;
    linked: number;
    failedVisits?: number;
    /** The first few failed visits and why (a failure kind, else `unknown`). */
    failures?: { visitId: string; reason: string }[];
    /** Visits where a source had more photos in a day than one search reads. */
    truncatedVisits?: number;
    /** `ok`, `notConfigured`, or a failure kind (`unreachable`, `auth`, …). */
    sources: Partial<Record<PhotoProvider, string>>;
  } | null;
}

export async function getAutoLinkStatus(): Promise<AutoLinkStatus> {
  const res = await api.get<Envelope<AutoLinkStatus>>("/places/visits/photos/auto-link");
  return res.data.data;
}

/** What a finished pass reports; the same figures the status keeps as `lastRun`. */
export interface AutoLinkRunResult {
  visits: number;
  linked: number;
  failedVisits: number;
  failures: { visitId: string; reason: string }[];
  truncatedVisits: number;
}

/**
 * Switch the account setting. Switching on starts a pass over every existing
 * visit; `onProgress` follows that job and the returned result says how it
 * ended. Null when no pass was started (switched off).
 */
export async function setAutoLinkEnabled(
  enabled: boolean,
  onProgress?: (progress: { done: number; total: number } | null) => void
): Promise<AutoLinkRunResult | null> {
  const res = await api.put<Envelope<{ enabled: boolean; jobId: string | null }>>(
    "/places/visits/photos/auto-link",
    { enabled }
  );
  const jobId = res.data.data.jobId;
  if (jobId === null) return null;
  return waitForJob<AutoLinkRunResult>(jobId, { onPoll: (job) => onProgress?.(job.progress) });
}

/** "Alle automatisch verknüpften entfernen": the server also remembers each as refused. */
export async function removeAutoLinkedVisitPhotos(visitId: string): Promise<number> {
  const res = await api.delete<Envelope<{ removed: number }>>(
    `/places/visits/${visitId}/photos/auto`
  );
  return res.data.data.removed;
}

/** Choose the place page's lead photograph; null returns it to the first one. */
export async function setPlaceCover(placeId: string, photoId: string | null): Promise<void> {
  await api.put(`/places/${placeId}/cover`, { photoId });
}

/** A named thing hanging off a place — a list it is in, a trip a visit is filed under. */
export interface NamedRef {
  id: string;
  name: string;
}

/** What hangs off one place, counted — see `GET /places/:id/related`. */
export interface PlaceRelations {
  /** Every visit row, planned ones included. */
  visitCount: number;
  plannedVisitCount: number;
  photoCount: number;
  documentCount: number;
  lists: NamedRef[];
  trips: NamedRef[];
  roadtripStationCount: number;
}

export async function getPlaceRelations(placeId: string): Promise<PlaceRelations> {
  const res = await api.get<Envelope<PlaceRelations>>(`/places/${placeId}/related`);
  return res.data.data;
}

/** Which place a merged group comes from — see `POST /places/:id/merge`. */
export interface PlaceMergeInput {
  /** The duplicate, folded into the place in the URL and then deleted. */
  sourceId: string;
  fields: {
    name: "target" | "source";
    localName: "target" | "source";
    category: "target" | "source";
    position: "target" | "source";
    address: "target" | "source";
    notes: "target" | "source" | "both";
  };
}

/** Fold `input.sourceId` into `targetId` in one transaction; answers with the place that stays. */
export async function mergePlace(targetId: string, input: PlaceMergeInput): Promise<Place> {
  const res = await api.post<Envelope<Place>>(`/places/${targetId}/merge`, input);
  return res.data.data;
}

export const placesApi = {
  list: listPlaces,
  count: countPlaces,
  get: getPlace,
  create: createPlace,
  update: updatePlace,
  remove: deletePlace,
  createVisit,
  updateVisit,
  deleteVisit,
  listVisitPhotos,
  uploadVisitPhotos,
  updateVisitPhoto,
  deleteVisitPhoto,
};
