import { photoTimes, type PhotoTimes } from "../../services/trips/photoTimes";

/** The shape a trip photo is sent in — shared by trips.ts (GET /trips/:id) and tripPhotos.ts. */
export interface PhotoDto {
  id: string;
  url: string;
  caption: string | null;
  takenAt: string | null;
  /** The instant as its place read it (ADR 0002 D3); `takenAt` stays as the legacy mirror. */
  times: PhotoTimes;
  /** Where it was taken, from the import or the upload; null when not stored (forgejo#132 item 11). */
  lat: number | null;
  lon: number | null;
  /** The stop it is filed at — a roadtrip station or a timeline stop of this trip; null when none (forgejo#139). */
  stopId: string | null;
  sortIdx: number;
  mimetype: string;
  sizeBytes: number;
  createdAt: string;
}

export function toPhotoDto(p: {
  id: string;
  tripId: string;
  caption: string | null;
  takenAt: Date | null;
  lat: number | null;
  lon: number | null;
  stopId: string | null;
  sortIdx: number;
  mimetype: string;
  sizeBytes: number;
  createdAt: Date;
}): PhotoDto {
  return {
    id: p.id,
    url: `/api/v1/trips/${p.tripId}/photos/${p.id}/file`,
    caption: p.caption,
    takenAt: p.takenAt?.toISOString() ?? null,
    times: photoTimes(p.takenAt, p.lat, p.lon),
    lat: p.lat,
    lon: p.lon,
    stopId: p.stopId,
    sortIdx: p.sortIdx,
    mimetype: p.mimetype,
    sizeBytes: p.sizeBytes,
    createdAt: p.createdAt.toISOString(),
  };
}
