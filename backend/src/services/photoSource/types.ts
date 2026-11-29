/**
 * The photo-source layer: what a trip needs from a photo library, independent
 * of which software holds it. Immich is the first implementation
 * (`immichSource.ts`); the routes, the asset proxy, the cover and the import
 * job talk to this interface only.
 *
 * Failures keep the fixed vocabulary
 * `unreachable | auth | notFound | protocol | invalidUrl` (`ImmichErrorKind`):
 * every implementation throws an error carrying one of those `kind`s, because
 * the routes and the frontend's `immichFailureKind()` read nothing else.
 */
import type { Readable } from "node:stream";

import type { PrivateTargetCode } from "../egress/privateTargets";
import type { ImmichErrorKind } from "../immich/types";

export type PhotoSourceKind = "immich" | "photoprism";

export const PHOTO_SOURCE_KINDS: readonly PhotoSourceKind[] = ["immich", "photoprism"];

/** Rendition of an asset the proxy may ask for. */
export type PhotoSourceThumbnailSize = "thumbnail" | "preview";

export interface PhotoSourceAlbum {
  id: string;
  /** Wire name kept from Immich; the routes and the frontend read it as is. */
  albumName: string;
  /** Null when the source cannot tell (PhotoPrism): unknown, never 0. */
  assetCount: number | null;
  thumbnailAssetId: string | null;
  /**
   * What kind of collection this is. Absent for Immich (always an album);
   * PhotoPrism also has folders, moments, months and states (forgejo#434).
   */
  kind?: "album" | "folder" | "moment" | "month" | "state";
  /** The year the source files the collection under (PhotoPrism `Year`); absent when it does not say. */
  year?: number | null;
}

export interface PhotoSourceAsset {
  id: string;
  type: "IMAGE" | "VIDEO";
  /**
   * ISO-8601 capture instant, or null when the source has no trustworthy one.
   * Never the epoch: an undated photo is not a photo from 1970 (abstention).
   */
  fileCreatedAt: string | null;
  originalFileName: string;
  mimeType: string;
  /** Null when the source does not know it — never 0 (abstention). */
  sizeBytes: number | null;
  lat: number | null;
  lon: number | null;
  city?: string;
  country?: string;
  /**
   * Quality hints for cover suggestions. Each is absent when the source does
   * not say — never a default that would read as a verdict (abstention).
   */
  favorite?: boolean;
  width?: number | null;
  height?: number | null;
  /** Camera make from EXIF; absent on screenshots and scans. */
  cameraMake?: string | null;
  /** The source's own quality score (PhotoPrism 0-7). */
  quality?: number | null;
}

/** One person the source recognised; only named ones are offered as "Das bin ich". */
export interface PhotoSourcePerson {
  id: string;
  name: string;
}

/** One page of an album's assets. */
export interface PhotoSourceAssetPage {
  assets: PhotoSourceAsset[];
  /** Next page to ask for, or null when this was the last one. */
  nextPage: number | null;
  /**
   * The source had more than this implementation is willing to read, so the
   * list is a prefix of the album, not the album.
   */
  truncated: boolean;
}

/** Inclusive on both ends, as Immich treats them. */
export interface PhotoSourceTimeRange {
  takenAfter: Date;
  takenBefore: Date;
}

/** Narrow a time search to the photos a recognised person is in. */
export interface PhotoSourceSearchFilter {
  personId?: string;
}

/** Assets taken in a time range; `truncated` when the source had more than one search reads. */
export interface PhotoSourceTimeSearch {
  assets: PhotoSourceAsset[];
  truncated: boolean;
}

export interface PhotoSourceStream {
  stream: Readable | NodeJS.ReadableStream;
  contentType: string;
  contentLength: number | null;
  /**
   * How the source answered a forwarded `Range`: the part it sent (206), or `unsatisfiable`
   * (416, with the total when it named one). Absent when no range was sent or the source
   * answered whole (200).
   */
  range?: UpstreamRange;
}

export type UpstreamRange =
  | { kind: "partial"; start: number; end: number; total: number }
  | { kind: "unsatisfiable"; total: number | null }
  | { kind: "invalid" };

export interface PhotoSourceTestResult {
  success: boolean;
  /** English, for logs. The UI renders a localized string keyed off `kind`. */
  message: string;
  kind?: ImmichErrorKind;
  /** `PRIVATE_TARGET` beside `invalidUrl`: a host this account may not reach. */
  code?: PrivateTargetCode;
  details?: { version?: string; user?: string };
}

export interface PhotoSourceProvider {
  readonly kind: PhotoSourceKind;
  test(): Promise<PhotoSourceTestResult>;
  listAlbums(): Promise<PhotoSourceAlbum[]>;
  /** `page` is 0-based; follow `nextPage` until it is null. */
  listAlbumAssets(albumId: string, page: number): Promise<PhotoSourceAssetPage>;
  /**
   * The assets whose capture time falls in `range` (library-wide, not one
   * album). The caller re-checks each `fileCreatedAt`: a source may return a
   * slightly wider set, and an asset without a trustworthy capture time
   * carries null, which no window contains.
   */
  searchAssetsByTime(
    range: PhotoSourceTimeRange,
    filter?: PhotoSourceSearchFilter
  ): Promise<PhotoSourceTimeSearch>;
  /** The named people of the library, read on demand and never stored. */
  listPeople(): Promise<PhotoSourcePerson[]>;
  streamThumbnail(assetId: string, size: PhotoSourceThumbnailSize): Promise<PhotoSourceStream>;
  /** `range`: the bounded `Range` header to forward (`byteRange.upstreamRangeHeader`). */
  streamOriginal(assetId: string, range?: string): Promise<PhotoSourceStream>;
}
