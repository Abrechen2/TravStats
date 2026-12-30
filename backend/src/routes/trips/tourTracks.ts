import { Router, Request, Response, NextFunction } from "express";
import { trackStartZones, workoutTimes } from "../../services/trips/workoutTimes";
import multer from "multer";
import { Prisma } from "../../prisma";
import { z } from "zod";

import { prisma } from "../../db";
import { authenticate, requireWriteScope, AuthRequest } from "../../middleware/auth";
import { rejectDemo } from "../../middleware/demoGuard";
import { AppError } from "../../middleware/errorHandler";
import { FILE_LIMITS } from "../../config/constants";
import { TRACK_SOURCES, pullDawarichTrackSchema } from "../../schemas/tour";
import { parseTrackFile } from "../../services/tour/tracks/parseTrackFile";
import { ingestedTrackColumns, isDuplicateExternalRef } from "../../services/tour/tracks/trackRow";
import { relocalizedTrackName } from "../../services/tour/tracks/workoutName";
import { readArchiveBlock } from "../../services/tour/tracks/gpxArchive";
import { ingestTrack } from "../../services/tour/tracks/ingestTrack";
import {
  EmptyDawarichWindowError,
  pullDawarichWindow,
  resolveDawarichWindow,
} from "../../services/tour/tracks/pullDawarichTrack";
import { createDawarichClient } from "../../services/dawarich/dawarichClient";
import { getDawarichConnection } from "../../services/dawarich/dawarichResolver";
import { DawarichError } from "../../services/dawarich/errors";
import { resolveRouteFromRequest } from "./tourRoutes";
import logger from "../../utils/logger";
import {
  propagateWrite,
  shareSnapshot,
  SHARE_TX_TIMEOUT_MS,
} from "../../services/sharing/propagate";
import { prefillTourDateFromTrack } from "../../services/tour/tourDay";
import {
  DAY_PATTERN,
  TIME_PATTERN,
  recordingFileRef,
  untimedInstant,
} from "../../services/tour/tracks/untimedTrack";
import { filterParsedTrack } from "../../services/tracks/recordingJitter";
import { jitterModeOfRoute } from "../../services/tracks/tourJitterMode";

/**
 * Recorded tracks for a tour route section (Phase 3b, task 4) — split out
 * as its own same-prefix satellite router, the pattern `tourLegs.ts` and
 * `tourRouting.ts` already use. Mounted at the SAME `/trips` prefix as
 * those, LAST among the tour satellites (see `mounts.ts`).
 *
 * A track hangs off the SECTION and a time window, never a leg — see the
 * `TripRouteTrack` model's own doc comment in schema.prisma. This router
 * only stores it; adopting a segment of it onto a leg is a separate,
 * explicit action (task 5, `services/tour/tracks/adoptTrack.ts`, called from
 * `tourLegs.ts`).
 *
 * **Middleware is PER ROUTE, never `router.use()`** — a router-level
 * `authenticate` here would swallow every LATER `/api/v1` mount's requests,
 * exactly the phase-1 bug that 401'd the public pairing endpoints. See the
 * regression test in `__tests__/tourTracks.test.ts`.
 */

const router = Router();

/**
 * `multer.memoryStorage()`, deliberately NOT a new `diskStorage` instance in
 * `middleware/upload.ts`. A GPX file has no life after parsing — only the
 * simplified geometry is persisted, as a database column — so writing it to
 * disk would create a seventh upload directory that would then need
 * registering in `BACKED_UP_UPLOAD_DIRS` (`config/uploadDirs.ts` — the list
 * that once held three of six and silently left users' photos out of every
 * backup) and would leave raw location history on disk with a cleanup path
 * nobody asked for.
 */
const gpxUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: FILE_LIMITS.GPX_TRACK_MAX_SIZE },
});

/**
 * Exported for `routes/cruises/tracks.ts` (2.7): a cruise recording is the
 * same kind of file under the same limit.
 *
 * Wraps `gpxUpload.single(...)` manually — same shape as
 * `routes/settings/profilePicture.ts` — so an oversized (or otherwise
 * rejected) upload surfaces as a normal 400 `AppError` instead of falling
 * through to the generic 500 path the shared errorHandler uses for an
 * unrecognised `MulterError`.
 */
export function handleGpxUpload(req: Request, res: Response, next: NextFunction): void {
  gpxUpload.single("file")(req, res, (err: unknown) => {
    if (err) {
      if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
        const maxMb = FILE_LIMITS.GPX_TRACK_MAX_SIZE / (1024 * 1024);
        return next(
          new AppError(
            `Track file too large — maximum size is ${maxMb} MB`,
            400,
            "TRACK_FILE_TOO_LARGE"
          )
        );
      }
      const message = err instanceof Error ? err.message : "Upload failed";
      return next(new AppError(message, 400));
    }
    next();
  });
}

/**
 * Write-side boundary check on `TripRouteTrack.source` — same reasoning as
 * `acceptedLegSource` in `routes/trips/tourRouting.ts`: this endpoint only
 * ever writes the literal `"gpx"` below, so this can never actually fail
 * today. It is cheap insurance against a future change silently writing a
 * value this column isn't meant to hold, rather than an `as` cast past the
 * `any`-forbidden rule.
 */
const trackSource = z.enum(TRACK_SOURCES);

export interface TrackMetaRow {
  id: string;
  routeId: string;
  source: string;
  name: string | null;
  startedAt: Date;
  endedAt: Date;
  timesKnown: boolean;
  pointCount: number;
  /** See `TripRouteTrack.jitterDropped` in schema.prisma (forgejo#319). */
  jitterDropped: number | null;
  distanceKm: number;
  /** See `TripRouteTrack.truncated`'s doc comment in schema.prisma. Always
   *  `false` for `source: "gpx"`. */
  truncated: boolean;
  ascentM: number | null;
  descentM: number | null;
  movingSeconds: number | null;
  externalRef: string | null;
  createdAt: Date;
}

export interface TrackRow extends TrackMetaRow {
  geometry: Prisma.JsonValue;
  /** Recording-segment starts and the raw running distance, both nullable on
   *  rows written before they existed. See the schema comments. */
  segmentStarts: Prisma.JsonValue;
  cumulativeKm: Prisma.JsonValue;
  elevations: Prisma.JsonValue;
}

/**
 * Selected explicitly — NEVER `include`d and stripped later. A track is
 * location history: shipping its geometry on a list call means megabytes
 * per request and puts a user's movements into a response an intermediary
 * might cache.
 */
const TRACK_META_SELECT = {
  id: true,
  routeId: true,
  source: true,
  name: true,
  startedAt: true,
  endedAt: true,
  timesKnown: true,
  pointCount: true,
  jitterDropped: true,
  distanceKm: true,
  truncated: true,
  ascentM: true,
  descentM: true,
  movingSeconds: true,
  externalRef: true,
  createdAt: true,
} as const;

function toTrackMetaDto(
  track: TrackMetaRow,
  zones: ReadonlyMap<string, string | null>
): Record<string, unknown> {
  return {
    times: workoutTimes(track, zones),
    id: track.id,
    routeId: track.routeId,
    source: track.source,
    name: track.name,
    startedAt: track.startedAt,
    endedAt: track.endedAt,
    timesKnown: track.timesKnown,
    pointCount: track.pointCount,
    jitterDropped: track.jitterDropped,
    distanceKm: track.distanceKm,
    truncated: track.truncated,
    ascentM: track.ascentM,
    descentM: track.descentM,
    movingSeconds: track.movingSeconds,
    externalRef: track.externalRef,
    createdAt: track.createdAt,
  };
}

/**
 * The detail shape carries the elevation profile beside the line: the
 * running raw distance (x) and the height at each vertex (y). Both are
 * aligned with `geometry`; either may be null on rows written before.
 */
function toTrackDto(
  track: TrackRow,
  zones: ReadonlyMap<string, string | null>
): Record<string, unknown> {
  return {
    ...toTrackMetaDto(track, zones),
    geometry: track.geometry,
    cumulativeKm: track.cumulativeKm,
    elevationProfile: track.elevations,
  };
}

/**
 * Optional form fields beside the file. `externalRef` is the source record's
 * own id (a HealthKit workout UUID or a Health Connect exercise-session id
 * from the Companion) so the same workout uploaded twice is refused instead
 * of stored twice; `origin` says the file was exported FROM somewhere rather
 * than recorded as that format, which is what the Companion's workout import
 * sends (`companion#9`: iOS reads HealthKit, Android reads Health Connect).
 */
const uploadFieldsSchema = z.object({
  externalRef: z.string().trim().min(1).max(200).optional(),
  origin: z.enum(["healthkit", "healthconnect"]).optional(),
  /** The ride's day (and start) for a GPX that has no timestamps of its own. */
  date: z.string().regex(DAY_PATTERN).optional(),
  startTime: z.string().regex(TIME_PATTERN).optional(),
});

/**
 * Track must exist AND belong to this route (which `resolveRoute` already
 * tied to this user). Exported for `routes/trips/tourLegs.ts`'s `track`
 * leg-override branch — same ownership check, reused rather than
 * reimplemented, so a track id from another user's route 404s there too.
 */
export async function resolveTrack(routeId: string, trackId: string): Promise<TrackRow> {
  const track = await prisma.tripRouteTrack.findFirst({ where: { id: trackId, routeId } });
  if (!track) throw new AppError("Track not found", 404);
  return track;
}

const alreadyImported = (): AppError =>
  new AppError(
    "This recording has already been imported into this tour",
    409,
    "TRACK_ALREADY_IMPORTED"
  );

/**
 * POST /trips/:id/routes/:routeId/tracks
 *
 * multipart/form-data, one GPX file under the field name "file". Pipeline:
 * `parseGpx` -> `ingestTrack` -> store. The two `null` cases are DIFFERENT
 * user-facing failures and must not collapse into one message: `parseGpx`
 * returning `null` means the file could not be read as GPX at all (broken
 * or unrelated XML); `ingestTrack` returning `null` means the file parsed
 * fine but has no timestamps, so it cannot be placed in time. One is "wrong
 * or broken file", the other is "valid file we cannot use yet".
 *
 * `rejectDemo` sits ABOVE `handleGpxUpload`, which is the whole point of its
 * position: an independent review on 2026-09-17 (finding A5) found this to be
 * the one upload route the demo guard had missed, and a refusal below multer
 * would already have read the body. A track is location history — worse to
 * accept from one stranger and show to the next than a photograph, which the
 * other six upload routes already refuse for this account.
 */
router.post(
  ["/trips/:id/routes/:routeId/tracks", "/tours/:routeId/tracks"],
  authenticate,
  requireWriteScope,
  rejectDemo,
  handleGpxUpload,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.userId!;
      const routeId = await resolveRouteFromRequest(userId, req);

      if (!req.file) {
        throw new AppError("No track file uploaded", 400);
      }
      const fields = uploadFieldsSchema.safeParse(req.body ?? {});
      if (!fields.success) throw new AppError(fields.error.message, 400);

      const file = await parseTrackFile(req.file.buffer, req.file.originalname);
      if (!file) {
        throw new AppError(
          "The file could not be read as GPX, TCX or FIT",
          400,
          "TRACK_FILE_UNREADABLE"
        );
      }

      // Jitter out before anything is measured (forgejo#319).
      const mode = await jitterModeOfRoute(routeId);
      const ingested = ingestTrack(filterParsedTrack(file.track, mode), {
        untimedAt:
          file.format === "gpx" && fields.data.date
            ? untimedInstant(file.track, fields.data.date, fields.data.startTime)
            : undefined,
      });
      if (!ingested) {
        throw new AppError(
          "This recording has no timestamps, so it cannot be placed in time",
          400,
          "TRACK_NO_TIMESTAMPS"
        );
      }

      // Our own export says which recording it is, as the archive import reads it.
      const own = file.format === "gpx" ? readArchiveBlock(req.file.buffer.toString("utf8")) : null;
      if (
        own &&
        (await prisma.tripRouteTrack.findFirst({ where: { routeId, id: own.track.id } }))
      ) {
        throw alreadyImported();
      }
      const externalRef =
        fields.data.externalRef ??
        (own
          ? (own.track.externalRef ?? `travstats:${own.track.id}`)
          : recordingFileRef(req.file.buffer, file.track.points, ingested.timesKnown));

      const source = trackSource.parse(fields.data.origin ?? file.format);
      // A Companion workout is named on the phone in the phone's zone; its
      // clock is re-read at the track's first point (`workoutName.ts`).
      const workoutName = fields.data.origin
        ? relocalizedTrackName(file.track.name, ingested.startedAt, ingested.geometry)
        : null;
      let track;
      try {
        // The track, the tour's own follow-ups and their propagation commit together: a failure
        // in the members' copies leaves nothing stored, so a retry is not a "duplicate".
        track = await prisma.$transaction(
          async (tx) => {
            const routeBefore = await shareSnapshot(tx, "tour", routeId);
            const created = await tx.tripRouteTrack.create({
              data: {
                routeId,
                source,
                name: workoutName ?? file.track.name,
                ...ingestedTrackColumns(ingested),
                externalRef,
                // A file upload refuses an oversized file outright (see
                // `handleGpxUpload` above) rather than ever storing a shortened
                // one — always false here, unlike the Dawarich pull below.
                truncated: false,
              },
            });
            // The Companion made the tour under the same generated name; it follows
            // the track unless the user has renamed it since.
            if (workoutName && file.track.name)
              // share-exempt: renames a tour after a recording; the propagateWrite below carries it
              await tx.tripRoute.updateMany({
                where: { id: routeId, name: file.track.name },
                data: { name: workoutName },
              });
            // A day tour with no date takes the recording's day (D2).
            await prefillTourDateFromTrack(routeId, created, tx);
            await propagateWrite(tx, userId, "tour", routeId, routeBefore);
            return created;
          },
          { timeout: SHARE_TX_TIMEOUT_MS }
        );
      } catch (error) {
        if (isDuplicateExternalRef(error)) {
          throw alreadyImported();
        }
        throw error;
      }

      logger.info({
        operation: "tour.track.create",
        trackId: track.id,
        routeId,
        source,
        pointCount: track.pointCount,
      });
      res.status(201).json({ track: toTrackDto(track, await trackStartZones([track.id])) });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * POST /trips/:id/routes/:routeId/tracks/dawarich
 *
 * Pull a time window from the caller's Dawarich instance and store it as a
 * track, same pipeline shape as the GPX upload above: fetch -> `ingestTrack`
 * -> store. The pure parts (which window to pull, points -> `ParsedTrack`)
 * live in `services/tour/tracks/pullDawarichTrack.ts`; this handler is the
 * HTTP surface — resolve ownership, resolve the connection, run the
 * pipeline, translate failures.
 *
 * Body is `{ startedAt?, endedAt? }`, both optional — the default window is
 * the section's own date span (from its stops), so the common case is one
 * click. `resolveDawarichWindow` does the actual fallback; `null` here
 * means neither an override nor a dated stop could supply one of the two
 * sides, which is a 400 (bad request), not a Dawarich failure.
 *
 * Three DIFFERENT failure shapes, deliberately not collapsed into one:
 *  - No connection resolved at all -> 409, `{error: "notConfigured"}`.
 *  - The connection is configured but Dawarich itself failed (unreachable,
 *    rejected the key, …) -> 409, `{error: <DawarichErrorKind>}` — the
 *    FIXED vocabulary `errors.ts` defines, which the frontend parses.
 *  - The connection worked but the window has no points, or too few to form
 *    a track -> 409 with a plain message (`EmptyDawarichWindowError`), no
 *    `kind` — this is not an upstream failure, so it does not belong to
 *    that vocabulary.
 * All three are 409 ("the request is fine, this instance/window cannot
 * answer it right now"), never 502 — unlike the Immich album routes, which
 * use 502 for an upstream failure; a single-shot import like this one has
 * no "degraded panel" to fall back to, so 409 covers every case uniformly.
 *
 * A FOURTH, non-failure outcome: the pull can succeed but be TRUNCATED
 * (`dawarichClient.ts`'s `MAX_PAGES` cap) — the stored track then has
 * `truncated: true` in its response and its listed row, rather than only a
 * log line, so a partial window is never presented with a complete one's
 * confidence.
 */
router.post(
  ["/trips/:id/routes/:routeId/tracks/dawarich", "/tours/:routeId/tracks/dawarich"],
  authenticate,
  requireWriteScope,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.userId!;
      const routeId = await resolveRouteFromRequest(userId, req);
      const body = pullDawarichTrackSchema.parse(req.body);

      const stops = await prisma.tripStop.findMany({
        where: { routeId },
        select: { startDate: true, endDate: true, lat: true, lon: true },
      });
      const window = resolveDawarichWindow(stops, {
        startedAt: body.startedAt,
        endedAt: body.endedAt,
      });
      if (!window) {
        throw new AppError(
          "This section has no dated stops to derive a time window from — provide startedAt/endedAt",
          400,
          "DAWARICH_NO_DATED_STOPS"
        );
      }
      if (window.startAt.getTime() > window.endAt.getTime()) {
        throw new AppError(
          "The resolved time window is invalid (end before start)",
          400,
          "DAWARICH_WINDOW_INVALID"
        );
      }

      const connection = await getDawarichConnection(userId);
      if (!connection) {
        res.status(409).json({
          error: "notConfigured",
          message: "No Dawarich connection configured",
        });
        return;
      }

      const client = createDawarichClient(connection);
      const mode = await jitterModeOfRoute(routeId);

      let ingested;
      let truncated: boolean;
      try {
        ({ ingested, truncated } = await pullDawarichWindow(
          client,
          { startAt: window.startAt, endAt: window.endAt },
          (parsed) => filterParsedTrack(parsed, mode)
        ));
      } catch (error) {
        if (error instanceof DawarichError) {
          res.status(409).json({ error: error.kind, message: error.message });
          return;
        }
        if (error instanceof EmptyDawarichWindowError) {
          throw new AppError(
            error.message,
            409,
            error.reason === "empty" ? "DAWARICH_WINDOW_EMPTY" : "DAWARICH_TOO_FEW_POINTS"
          );
        }
        throw error;
      }

      const source = trackSource.parse("dawarich");
      const track = await prisma.$transaction(
        async (tx) => {
          const routeBefore = await shareSnapshot(tx, "tour", routeId);
          const created = await tx.tripRouteTrack.create({
            data: {
              routeId,
              source,
              name: null,
              ...ingestedTrackColumns(ingested),
              // Reaches the stored row (and from there the API response and
              // `TourTrackList`) rather than only the log line
              // `dawarichClient.ts` already writes — a partial pull must not be
              // presented with the same confidence as a complete one.
              truncated,
            },
          });
          // A day tour with no date takes the recording's day (D2).
          await prefillTourDateFromTrack(routeId, created, tx);
          await propagateWrite(tx, userId, "tour", routeId, routeBefore);
          return created;
        },
        { timeout: SHARE_TX_TIMEOUT_MS }
      );

      logger.info({
        operation: "tour.track.pullDawarich",
        trackId: track.id,
        routeId,
        source,
        pointCount: track.pointCount,
        truncated,
      });
      res.status(201).json({ track: toTrackDto(track, await trackStartZones([track.id])) });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * GET /trips/:id/routes/:routeId/tracks
 *
 * Metadata only — no `geometry` key at all, not merely an empty one. See
 * `TRACK_META_SELECT`'s doc comment for why.
 */
router.get(
  ["/trips/:id/routes/:routeId/tracks", "/tours/:routeId/tracks"],
  authenticate,
  requireWriteScope,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.userId!;
      const routeId = await resolveRouteFromRequest(userId, req);

      const tracks = await prisma.tripRouteTrack.findMany({
        where: { routeId },
        orderBy: { startedAt: "asc" },
        select: TRACK_META_SELECT,
      });

      const zones = await trackStartZones(tracks.map((t) => t.id));
      res.json({ tracks: tracks.map((t) => toTrackMetaDto(t, zones)) });
    } catch (error) {
      next(error);
    }
  }
);

/** GET /trips/:id/routes/:routeId/tracks/:trackId — WITH geometry. */
router.get(
  ["/trips/:id/routes/:routeId/tracks/:trackId", "/tours/:routeId/tracks/:trackId"],
  authenticate,
  requireWriteScope,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.userId!;
      const routeId = await resolveRouteFromRequest(userId, req);
      const track = await resolveTrack(routeId, req.params.trackId);

      res.json({ track: toTrackDto(track, await trackStartZones([track.id])) });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * DELETE /trips/:id/routes/:routeId/tracks/:trackId
 *
 * Deliberately does NOT touch any leg that previously adopted a segment of
 * this track. `TripRouteLeg` has no `trackId` column — adoption
 * (`routes/trips/tourLegs.ts`, the `track` source) COPIES the cut geometry
 * (`waypoints`) and the measured `distanceKm` onto the leg at adoption
 * time; it never stores a reference back to this row. So after this delete,
 * an adopted leg keeps its `source: "track"`, its valid waypoints, and its
 * real measured distance — it is not orphaned, because it was never wired
 * to this row in the first place. What IS lost is falsifiability: nothing
 * can any longer say WHICH recording that geometry came from, or that the
 * recording is gone. This is intentional, not an oversight left by a
 * missing cascade — recorded here so the next reader does not "fix" it by
 * adding one, which would silently blank out working, still-accurate legs.
 */
router.delete(
  ["/trips/:id/routes/:routeId/tracks/:trackId", "/tours/:routeId/tracks/:trackId"],
  authenticate,
  requireWriteScope,
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = req.userId!;
      const routeId = await resolveRouteFromRequest(userId, req);
      await resolveTrack(routeId, req.params.trackId);

      await prisma.$transaction(
        async (tx) => {
          const routeBefore = await shareSnapshot(tx, "tour", routeId);
          await tx.tripRouteTrack.delete({ where: { id: req.params.trackId } });
          await propagateWrite(tx, userId, "tour", routeId, routeBefore);
        },
        { timeout: SHARE_TX_TIMEOUT_MS }
      );

      logger.info({ operation: "tour.track.delete", trackId: req.params.trackId, routeId });
      res.status(204).send();
    } catch (error) {
      next(error);
    }
  }
);

export default router;
