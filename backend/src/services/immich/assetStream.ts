/**
 * Streaming one Immich asset to a response, once the caller's right to it is
 * settled — shared by every route that grants such a right (the album proxy,
 * the photo-journey preview, a place-visit photo that became a link).
 *
 * Moved out of `routes/immich/assetProxy.ts` unchanged when the third grant
 * arrived (forgejo#21). What differs between the routes is WHY the caller may
 * see the asset; everything after that decision must not differ at all.
 */
import type { Response } from "express";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import logger from "../../utils/logger";
import type { PhotoSourceProvider } from "../photoSource/types";
import {
  answersAsk,
  LOCAL_SLICE_START_CAP,
  rangeAsk,
  rangeOf,
  sliceStream,
  upstreamRangeHeader,
} from "./byteRange";

const CACHE_CONTROL = "private, max-age=86400, immutable";

/** 1x1 transparent PNG — painted instead of a broken-image icon on failure. */
const PLACEHOLDER_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64"
);

export function sendPlaceholder(res: Response, status: number): void {
  if (res.headersSent) return;
  res.status(status);
  res.setHeader("Content-Type", "image/png");
  res.setHeader("Cache-Control", "no-store");
  res.send(PLACEHOLDER_PNG);
}

/**
 * `pipeline()` rejects with `ERR_STREAM_PREMATURE_CLOSE` when the
 * *destination* (the HTTP response) closes before the source finishes —
 * exactly what happens when the client aborts the download mid-transfer.
 * That is routine browser behaviour (navigated away, cancelled a tile
 * fetch, closed the tab), not an upstream failure, so it must not be
 * logged as an error. `pipeline` already destroys both streams for us in
 * this case, closing the connection Immich was streaming over.
 */
function isClientAbort(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ERR_STREAM_PREMATURE_CLOSE"
  );
}

function destroyUpstream(stream: NodeJS.ReadableStream | Readable): void {
  const d = (stream as { destroy?: () => void }).destroy;
  if (typeof d === "function") d.call(stream);
}

/**
 * Stream one asset to the response, once the caller's right to it is settled.
 *
 * Shared by both grants below. What differs between them is WHY the caller may
 * see the asset; everything after that decision — headers, the pipeline, what a
 * client abort means, what an upstream failure paints — must not differ at all.
 */
export async function streamAsset(
  res: Response,
  source: PhotoSourceProvider,
  assetId: string,
  size: "thumbnail" | "preview" | "original",
  etag: string,
  /** The request's `Range` header: a video plays on iPad Safari only from a 206. */
  rangeHeader?: string
): Promise<void> {
  // The client's range, bounded, goes to the source with the original (a video's seek).
  const ask = rangeAsk(rangeHeader);
  if (ask === "unsatisfiable") {
    res.status(416);
    res.setHeader("Cache-Control", CACHE_CONTROL);
    res.end();
    return;
  }
  const upstream =
    size === "original"
      ? await source.streamOriginal(assetId, ask ? upstreamRangeHeader(ask) : undefined)
      : await source.streamThumbnail(assetId, size);

  if (upstream.range?.kind === "unsatisfiable") {
    res.status(416);
    res.setHeader("Cache-Control", CACHE_CONTROL);
    if (upstream.range.total !== null)
      res.setHeader("Content-Range", `bytes */${upstream.range.total}`);
    res.end();
    return;
  }
  const passed = upstream.range;
  // A 206 must answer what was asked, within the bound — anything else is the source misbehaving.
  if (passed && (passed.kind === "invalid" || !ask || !answersAsk(ask, passed))) {
    destroyUpstream(upstream.stream);
    logger.warn({ message: "photo_proxy_range_mismatch", context: { assetId } });
    sendPlaceholder(res, 502);
    return;
  }

  res.setHeader("Content-Type", upstream.contentType);
  res.setHeader("Cache-Control", CACHE_CONTROL);
  res.setHeader("ETag", etag);
  let body: NodeJS.ReadableStream | Readable = upstream.stream;
  if (passed?.kind === "partial") {
    res.status(206);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Range", `bytes ${passed.start}-${passed.end}/${passed.total}`);
    res.setHeader("Content-Length", String(passed.end - passed.start + 1));
  } else {
    // The source answered whole. A range is cut here only from the body's first bytes: reading
    // and discarding further would let one request pull gigabytes from the source.
    const total = upstream.contentLength;
    if (size === "original") res.setHeader("Accept-Ranges", "bytes");
    const local = ask && total !== null ? rangeOf(ask, total) : null;
    if (local === "unsatisfiable") {
      destroyUpstream(upstream.stream);
      res.status(416);
      res.setHeader("Content-Range", `bytes */${total}`);
      res.end();
      return;
    }
    if (local && local.start <= LOCAL_SLICE_START_CAP) {
      res.status(206);
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Content-Range", `bytes ${local.start}-${local.end}/${total}`);
      res.setHeader("Content-Length", String(local.end - local.start + 1));
      body = Readable.from(sliceStream(upstream.stream as AsyncIterable<Buffer>, local));
    } else if (total !== null) {
      res.setHeader("Content-Length", String(total));
    }
  }

  // `pipeline()` (over a bare `.pipe()`) propagates destruction in both
  // directions: if the client disconnects mid-download, `res` closes and
  // `upstream.stream` is destroyed with it, instead of holding the connection
  // to the user's Immich server open indefinitely (axios does not itself bound
  // the body transfer once streaming starts — see `fetchAssetStream`'s doc
  // comment). It also gives one place to distinguish a routine client abort
  // from a genuine upstream failure.
  try {
    await pipeline(body, res);
  } catch (pipeError) {
    if (isClientAbort(pipeError)) return;

    logger.error({
      message: "immich_proxy_stream_error",
      error: pipeError,
      context: { assetId },
    });

    // Bytes may already be on the wire — writing a fresh status/body would
    // throw ERR_HTTP_HEADERS_SENT. Tear the connection down instead.
    if (res.headersSent) {
      res.destroy();
    } else {
      sendPlaceholder(res, 502);
    }
  }
}
