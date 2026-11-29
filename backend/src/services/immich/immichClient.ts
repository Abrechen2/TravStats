/**
 * Typed wrapper around the Immich REST API.
 *
 * Pinned to Immich OpenAPI **3.0.1**. This is the ONLY file that knows Immich's
 * paths and payload shapes — when Immich shifts its API again (it has before:
 * `/api/asset` -> `/api/assets`), this file is the entire blast radius.
 *
 * Two shapes worth remembering:
 *  - `AlbumResponseDto` carries NO asset array. Album contents come from
 *    `POST /search/metadata` with `albumIds`, which is paginated.
 *  - `size=original` on `/assets/:id/thumbnail` is deprecated in v3; the
 *    original has its own endpoint.
 */
import { rangeStatusOk, upstreamRangeOf } from "./byteRange";
import type { UpstreamRange } from "../photoSource/types";
import axios, { AxiosRequestConfig } from "axios";
import type { ClientRequest } from "http";
import logger from "../../utils/logger";
import {
  PrivateTargetError,
  assertTargetAllowed,
  axiosAgentsFor,
  isPrivateTargetRefusal,
} from "../egress/privateTargets";
import {
  ImmichAlbum,
  ImmichAsset,
  ImmichAssetSize,
  ImmichConnection,
  ImmichError,
  privateTargetImmichError,
} from "./types";

/** Immich caps `size` at 1000. */
const PAGE_SIZE = 1000;
/** Hard stop so a misbehaving server can never spin us forever. */
const MAX_PAGES = 50;
const REQUEST_TIMEOUT_MS = 15_000;
/** Streaming a full-size original over a slow LAN needs more headroom. */
const STREAM_TIMEOUT_MS = 60_000;
/**
 * How long a started asset body may sit without a byte before the socket is
 * torn down. `STREAM_TIMEOUT_MS` ends at the response headers; without this a
 * server that stalls mid-body held the connection (and the browser's request)
 * open forever (forgejo#411).
 */
const STREAM_IDLE_TIMEOUT_MS = 60_000;
/** The only bodies the asset proxy forwards — never HTML, JSON or anything a
 * browser would interpret on this origin. */
const STREAMABLE_CONTENT_TYPE = /^(image|video)\//i;
/** SVG is an image type that carries script; opened directly it runs here. */
const ACTIVE_IMAGE_TYPE = /^image\/svg/i;

export interface ImmichClientOptions {
  /** Test seam for `STREAM_IDLE_TIMEOUT_MS`. */
  streamIdleTimeoutMs?: number;
}

export interface ImmichAssetStream {
  stream: NodeJS.ReadableStream;
  contentType: string;
  contentLength: number | null;
  range?: UpstreamRange;
}

export interface ImmichIdentity {
  id: string;
  email: string;
  name: string;
}

/**
 * An album's assets. `truncated` is true when Immich reported more pages than
 * MAX_PAGES allows — the list is then a prefix, not the album. It rides on the
 * array so the listing cache hands it to every caller unchanged.
 */
export type AlbumAssetList = ImmichAsset[] & { truncated?: boolean };

export interface ImmichClient {
  getServerVersion(): Promise<string>;
  whoami(): Promise<ImmichIdentity>;
  listAlbums(): Promise<ImmichAlbum[]>;
  listAlbumAssets(albumId: string): Promise<AlbumAssetList>;
  /**
   * Every image in a date range, across the whole library.
   *
   * The album search above answers "what is in this album"; the journey
   * scan needs "what was taken while nothing was recorded", which no
   * album expresses. Same endpoint, no `albumIds`, plus Immich's own
   * `takenAfter` / `takenBefore` so the range is filtered server-side
   * rather than by pulling the library and discarding most of it.
   */
  searchAssetsByDate(
    range: ImmichDateRange,
    filter?: { personId?: string }
  ): Promise<ImmichAssetPage>;
  /**
   * The named people of the library (`GET /people`, paged). Unnamed face
   * clusters are left out: nobody can recognise themselves in "Person 1042".
   */
  listPeople(): Promise<ImmichPerson[]>;
  fetchAssetStream(
    assetId: string,
    size: ImmichAssetSize,
    range?: string
  ): Promise<ImmichAssetStream>;
  /**
   * The id of the library asset whose content has this checksum, or null.
   *
   * `checksum` is SHA-1, base64 — the encoding Immich keeps in
   * `asset.checksum`. An exact match on the bytes, so a photo uploaded here as
   * a copy can be recognised in the library without guessing from its name
   * (forgejo#21).
   */
  findAssetIdByChecksum(checksum: string): Promise<string | null>;
}

export interface ImmichPerson {
  id: string;
  name: string;
}

/** Pages of `GET /people` read at most (10 x 500 people). */
const MAX_PEOPLE_PAGES = 10;
const PEOPLE_PAGE_SIZE = 500;

/** Inclusive on both ends, as Immich treats them. */
export interface ImmichDateRange {
  takenAfter: Date;
  takenBefore: Date;
}

export interface ImmichAssetPage {
  assets: ImmichAsset[];
  /**
   * Immich had more to give and we stopped at the page cap.
   *
   * Surfaced rather than logged and swallowed: a scan that silently saw
   * two thirds of a library would report "no forgotten journeys" with
   * the same confidence as one that saw all of it.
   */
  truncated: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function asNumberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nonEmpty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function asString(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

/**
 * Normalise anything thrown by axios into the four kinds the UI distinguishes.
 * An unknown non-axios throw is a protocol error — we never leak a raw stack.
 */
/** A rejected stream request may still hold an open upstream body (a 3xx). */
function destroyBody(error: unknown): void {
  const data = isRecord(error) && isRecord(error.response) ? error.response.data : undefined;
  if (isRecord(data) && typeof data.destroy === "function") {
    (data as { destroy: () => void }).destroy();
  }
}

function toImmichError(error: unknown, context: string): ImmichError {
  if (error instanceof ImmichError) return error;
  if (isPrivateTargetRefusal(error)) return privateTargetImmichError();

  if (isRecord(error) && error.isAxiosError === true) {
    const response = isRecord(error.response) ? error.response : undefined;
    const status = typeof response?.status === "number" ? response.status : undefined;

    if (status === 401 || status === 403) {
      return new ImmichError("auth", "Immich rejected the API key", status);
    }
    if (status === 404) {
      return new ImmichError("notFound", `Immich resource not found (${context})`, 404);
    }
    if (status === undefined || status >= 500) {
      return new ImmichError("unreachable", `Immich is unreachable (${context})`, status);
    }
    return new ImmichError("protocol", `Immich returned ${status} for ${context}`, status);
  }

  // Not an axios error at all — something genuinely unexpected (a programming
  // error, a thrown non-Error value, ...). The ImmichError we return keeps the
  // taxonomy the routes/UI depend on, but the original error and its stack
  // would otherwise vanish entirely, so log it here to keep the diagnostic
  // trail.
  logger.error({
    message: "immich_client_unexpected_error",
    error,
    context: { endpoint: context },
  });

  return new ImmichError("protocol", `Unexpected Immich failure (${context})`);
}

const RFC3339_OFFSET = /(?:Z|[+-]\d{2}:\d{2})$/i;

/**
 * A photo's capture time as a UTC instant (ADR 0002 D6, library boundary).
 * Immich sends `fileCreatedAt` as RFC 3339 with an offset; it is normalised to
 * one UTC form so ordering by string compares instants, not spellings. A value
 * WITHOUT an offset is a camera wall clock with no zone: `new Date()` would
 * read it in the SERVER's zone, so it is treated like a missing time (null).
 */
function captureInstant(value: unknown): string | null {
  if (typeof value !== "string" || !RFC3339_OFFSET.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function mapAsset(raw: unknown): ImmichAsset | null {
  // A non-string OR empty id would build `/assets//original` — drop it, for
  // symmetry with `listAlbums`'s strict `id.length > 0` filter.
  if (!isRecord(raw) || typeof raw.id !== "string" || raw.id.length === 0) return null;
  // Immich also has non-photo/video asset kinds (e.g. AUDIO). Coercing an
  // unexpected type into IMAGE would route it into the photo pipeline; drop
  // it instead — the caller already filters out `null`.
  if (raw.type !== "IMAGE" && raw.type !== "VIDEO") return null;
  const exif = isRecord(raw.exifInfo) ? raw.exifInfo : undefined;
  const city = exif?.city;
  const country = exif?.country;
  const make = exif?.make;
  const width = asNumberOrNull(exif?.exifImageWidth);
  const height = asNumberOrNull(exif?.exifImageHeight);

  return {
    id: raw.id,
    type: raw.type,
    fileCreatedAt: captureInstant(raw.fileCreatedAt),
    originalFileName: asString(raw.originalFileName, `${raw.id}.bin`),
    mimeType: asString(raw.originalMimeType, "application/octet-stream"),
    sizeBytes: asNumberOrNull(exif?.fileSizeInByte),
    lat: asNumberOrNull(exif?.latitude),
    lon: asNumberOrNull(exif?.longitude),
    // Only when Immich named one — absent, not "", so a missing hint stays missing.
    ...(nonEmpty(city) ? { city } : {}),
    ...(nonEmpty(country) ? { country } : {}),
    // Quality hints (cover suggestions): absent unless Immich said so.
    ...(typeof raw.isFavorite === "boolean" ? { favorite: raw.isFavorite } : {}),
    ...(width !== null && height !== null ? { width, height } : {}),
    ...(nonEmpty(make) ? { cameraMake: make } : {}),
  };
}

export function createImmichClient(
  conn: ImmichConnection,
  options: ImmichClientOptions = {}
): ImmichClient {
  const headers = { "x-api-key": conn.apiKey };
  // No redirects, for any connection: a 3xx is answered as `protocol`
  // (axios rejects a non-2xx), never followed towards a target nobody
  // checked. The agents pin DNS for an account that may not reach the LAN,
  // and such an account never goes through an env proxy (HTTP(S)_PROXY): the
  // pinned lookup would check the proxy, and the proxy would resolve the name.
  const transport: AxiosRequestConfig = {
    maxRedirects: 0,
    ...axiosAgentsFor(conn),
    ...(conn.allowPrivate ? {} : { proxy: false as const }),
  };
  const jsonConfig: AxiosRequestConfig = { headers, timeout: REQUEST_TIMEOUT_MS, ...transport };
  const idleTimeoutMs = options.streamIdleTimeoutMs ?? STREAM_IDLE_TIMEOUT_MS;
  // Every request is built from this one URL, so checking it here covers
  // each call; a name is checked again by the pinned lookup.
  const url = (suffix: string): string => {
    try {
      assertTargetAllowed(conn.baseUrl, conn);
    } catch (error) {
      if (error instanceof PrivateTargetError) throw privateTargetImmichError();
      throw error;
    }
    return `${conn.baseUrl}/api${suffix}`;
  };

  return {
    async getServerVersion(): Promise<string> {
      let data: unknown;
      try {
        ({ data } = await axios.get(url("/server/version"), jsonConfig));
      } catch (error) {
        throw toImmichError(error, "server/version");
      }
      if (!isRecord(data) || typeof data.major !== "number") {
        throw new ImmichError("protocol", "Immich returned an unexpected version payload");
      }
      return `${data.major}.${data.minor}.${data.patch}`;
    },

    async whoami(): Promise<ImmichIdentity> {
      let data: unknown;
      try {
        ({ data } = await axios.get(url("/users/me"), jsonConfig));
      } catch (error) {
        throw toImmichError(error, "users/me");
      }
      if (!isRecord(data) || typeof data.id !== "string") {
        throw new ImmichError("protocol", "Immich returned an unexpected identity payload");
      }
      return {
        id: data.id,
        email: asString(data.email, ""),
        name: asString(data.name, ""),
      };
    },

    async listAlbums(): Promise<ImmichAlbum[]> {
      let data: unknown;
      try {
        ({ data } = await axios.get(url("/albums"), jsonConfig));
      } catch (error) {
        throw toImmichError(error, "albums");
      }
      if (!Array.isArray(data)) {
        throw new ImmichError("protocol", "Immich returned an unexpected album payload");
      }
      // A missing/non-string id would otherwise collide as `{ id: "" }` — drop
      // it instead, consistent with mapAsset's handling of malformed assets.
      return data
        .filter(isRecord)
        .filter(
          (raw): raw is Record<string, unknown> & { id: string } =>
            typeof raw.id === "string" && raw.id.length > 0
        )
        .map((raw) => ({
          id: raw.id,
          albumName: asString(raw.albumName, ""),
          assetCount: asNumberOrNull(raw.assetCount) ?? 0,
          thumbnailAssetId:
            typeof raw.albumThumbnailAssetId === "string" ? raw.albumThumbnailAssetId : null,
        }));
    },

    async listAlbumAssets(albumId: string): Promise<AlbumAssetList> {
      const collected: ImmichAsset[] = [];
      let truncated = false;

      for (let page = 1; page <= MAX_PAGES; page += 1) {
        let data: unknown;
        try {
          ({ data } = await axios.post(
            url("/search/metadata"),
            { albumIds: [albumId], withExif: true, page, size: PAGE_SIZE },
            jsonConfig
          ));
        } catch (error) {
          throw toImmichError(error, `search/metadata album=${albumId}`);
        }

        const assets = isRecord(data) && isRecord(data.assets) ? data.assets : undefined;
        if (!assets || !Array.isArray(assets.items)) {
          throw new ImmichError("protocol", "Immich returned an unexpected search payload");
        }

        for (const raw of assets.items) {
          const mapped = mapAsset(raw);
          if (mapped) collected.push(mapped);
        }

        if (typeof assets.nextPage !== "string") break;
        // Immich still reports more pages, but we've hit the hard cap — the
        // gallery this returns is a silent partial unless we say so here.
        if (page === MAX_PAGES) truncated = true;
      }

      if (truncated) {
        logger.warn({
          message: "immich_album_assets_truncated",
          context: { albumId, maxPages: MAX_PAGES, collectedCount: collected.length },
        });
      }

      return Object.assign(collected, { truncated });
    },

    async findAssetIdByChecksum(checksum: string): Promise<string | null> {
      let data: unknown;
      try {
        ({ data } = await axios.post(url("/search/metadata"), { checksum, size: 1 }, jsonConfig));
      } catch (error) {
        throw toImmichError(error, "search/metadata checksum");
      }
      const assets = isRecord(data) && isRecord(data.assets) ? data.assets : undefined;
      if (!assets || !Array.isArray(assets.items)) {
        throw new ImmichError("protocol", "Immich returned an unexpected search payload");
      }
      const first = assets.items.map(mapAsset).find((asset) => asset !== null);
      return first?.id ?? null;
    },

    async searchAssetsByDate(
      { takenAfter, takenBefore }: ImmichDateRange,
      filter: { personId?: string } = {}
    ): Promise<ImmichAssetPage> {
      const collected: ImmichAsset[] = [];
      let truncated = false;

      for (let page = 1; page <= MAX_PAGES; page += 1) {
        let data: unknown;
        try {
          ({ data } = await axios.post(
            url("/search/metadata"),
            {
              takenAfter: takenAfter.toISOString(),
              takenBefore: takenBefore.toISOString(),
              // Videos cluster like photos but weigh far more per item and
              // add nothing the timestamps do not already say.
              type: "IMAGE",
              // Coordinates live in the EXIF block; without this the scan
              // gets timestamps and no places at all.
              withExif: true,
              // `personIds`: only photos this recognised person is in.
              ...(filter.personId ? { personIds: [filter.personId] } : {}),
              page,
              size: PAGE_SIZE,
            },
            jsonConfig
          ));
        } catch (error) {
          throw toImmichError(error, "search/metadata by date");
        }

        const assets = isRecord(data) && isRecord(data.assets) ? data.assets : undefined;
        if (!assets || !Array.isArray(assets.items)) {
          throw new ImmichError("protocol", "Immich returned an unexpected search payload");
        }

        for (const raw of assets.items) {
          const mapped = mapAsset(raw);
          if (mapped) collected.push(mapped);
        }

        if (typeof assets.nextPage !== "string") break;
        if (page === MAX_PAGES) truncated = true;
      }

      if (truncated) {
        logger.warn({
          message: "immich_date_search_truncated",
          context: {
            maxPages: MAX_PAGES,
            collectedCount: collected.length,
            takenAfter: takenAfter.toISOString(),
            takenBefore: takenBefore.toISOString(),
          },
        });
      }

      return { assets: collected, truncated };
    },

    async listPeople(): Promise<ImmichPerson[]> {
      const people: ImmichPerson[] = [];
      for (let page = 1; page <= MAX_PEOPLE_PAGES; page += 1) {
        let data: unknown;
        try {
          ({ data } = await axios.get(
            url(`/people?page=${page}&size=${PEOPLE_PAGE_SIZE}&withHidden=false`),
            jsonConfig
          ));
        } catch (error) {
          throw toImmichError(error, "people");
        }
        if (!isRecord(data) || !Array.isArray(data.people)) {
          throw new ImmichError("protocol", "Immich returned an unexpected people payload");
        }
        for (const raw of data.people) {
          if (!isRecord(raw) || typeof raw.id !== "string" || raw.id.length === 0) continue;
          if (raw.isHidden === true || !nonEmpty(raw.name)) continue;
          people.push({ id: raw.id, name: raw.name.trim() });
        }
        if (data.hasNextPage !== true) break;
      }
      return people;
    },

    /**
     * Returns a live upstream stream. The caller owns it: attach an `error`
     * listener or pipe it through `stream/promises` `pipeline()` — adding a
     * listener here would swallow errors the caller needs to see (or react to
     * with e.g. `res.destroy()`).
     *
     * `STREAM_TIMEOUT_MS` only bounds axios' connect/header phase; the body
     * is bounded by an idle timeout on the socket instead
     * (`STREAM_IDLE_TIMEOUT_MS`). Only `image/*` and `video/*` bodies are
     * returned — anything else is refused as `protocol`, so the proxy can never
     * serve upstream HTML or JSON from this origin.
     */
    async fetchAssetStream(
      assetId: string,
      size: ImmichAssetSize,
      range?: string
    ): Promise<ImmichAssetStream> {
      const suffix =
        size === "original"
          ? `/assets/${assetId}/original`
          : `/assets/${assetId}/thumbnail?size=${size}`;
      // A range is forwarded for the original only (a video's seek); a thumbnail is small.
      const forwarded = size === "original" ? range : undefined;

      let response;
      try {
        response = await axios.get(url(suffix), {
          headers: forwarded ? { ...headers, Range: forwarded } : headers,
          timeout: STREAM_TIMEOUT_MS,
          responseType: "stream",
          validateStatus: rangeStatusOk(forwarded),
          ...transport,
        });
      } catch (error) {
        destroyBody(error);
        throw toImmichError(error, `assets/${assetId} size=${size}`);
      }

      const stream = response.data as NodeJS.ReadableStream & { destroy?: () => void };
      const rangeAnswer = forwarded
        ? upstreamRangeOf(response.status, response.headers["content-range"])
        : undefined;
      if (rangeAnswer?.kind === "unsatisfiable") {
        stream.destroy?.();
        return { stream, contentType: "", contentLength: null, range: rangeAnswer };
      }
      const contentType = asString(response.headers["content-type"], "");
      if (!STREAMABLE_CONTENT_TYPE.test(contentType) || ACTIVE_IMAGE_TYPE.test(contentType)) {
        stream.destroy?.();
        throw new ImmichError(
          "protocol",
          `Immich answered assets/${assetId} with a non-media type (${contentType || "none"})`
        );
      }

      const request = response.request as ClientRequest | undefined;
      if (request && typeof request.setTimeout === "function") {
        request.setTimeout(idleTimeoutMs, () => {
          request.destroy(new ImmichError("unreachable", `Immich stalled on assets/${assetId}`));
        });
      }

      const rawLength = response.headers["content-length"];
      const contentLength = typeof rawLength === "string" ? Number(rawLength) : NaN;
      return {
        stream,
        contentType,
        contentLength: Number.isFinite(contentLength) ? contentLength : null,
        ...(rangeAnswer ? { range: rangeAnswer } : {}),
      };
    },
  };
}
