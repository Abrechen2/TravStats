import { Router, type NextFunction, type Response } from "express";
import { z } from "zod";

import {
  authenticate,
  requireAdmin,
  requireWriteScope,
  type AuthRequest,
} from "../middleware/auth";
import { rejectDemo } from "../middleware/demoGuard";
import { getLocationProvider } from "../services/locationProvider/provider";
import {
  holdsTravTrackData,
  travTrackInstanceOn,
  travTrackOffered,
} from "../services/travtrack/availability";
import { setTravTrackConfig, travTrackConfig } from "../services/travtrack/config";
import { travTrackTier } from "./travtrack/gate";
import dayRoutes from "./travtrack/day";
import daySourceRoutes from "./travtrack/daySources";
import diagnosticsRoutes from "./travtrack/diagnostics";
import exploredRoutes from "./travtrack/explored";
import exportRoutes from "./travtrack/export";
import legRoutes from "./travtrack/legs";
import importRoutes from "./travtrack/imports";
import monthRoutes from "./travtrack/months";
import ingestSourceRoutes from "./travtrack/ingestSources";
import ingestTokenRoutes from "./travtrack/ingestTokens";
import photoRoutes from "./travtrack/photos";
import placeRoutes from "./travtrack/places";
import timeAtPlacesRoutes from "./travtrack/timeAtPlaces";
import pointRoutes from "./travtrack/points";
import stopPlaceRoutes from "./travtrack/stopPlaces";
import shareSnapshotRoutes from "./travtrack/shareSnapshot";
import viewRoutes from "./travtrack/views";
import zoneRoutes from "./travtrack/zones";
import cleanupRoutes from "./travtrack/cleanup";
import roadtripPreviewRoutes from "./travtrack/roadtripPreview";
import tourFromTrackRoutes from "./travtrack/tourFromTrack";

/**
 * TravTrack, the own location history (TravTrack plan, phase 2): the router
 * every `/travtrack/*` path lives under. Bare response family (ADR 0001).
 *
 * Mounted at `/api/v1` beside TravPlan, so later trip-scoped paths can live
 * here too. No router-wide middleware: every route names its own
 * authentication and its gate tier (`routes/travtrack/gate.ts`), because a
 * router mounted at `/api/v1` with a blanket `use` would answer for paths that
 * are not its own.
 */

const router = Router();

/** Where TravTrack takes positions from on this server. */
export const TRAVTRACK_SOURCES = ["companion", "gpx", "owntracks", "overland"] as const;

function route(fn: (req: AuthRequest, res: Response) => Promise<void>) {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    void fn(req, res).catch(next);
  };
}

/**
 * How a client learns what TravTrack is doing here. `enabled`: the instance
 * captures and shows. `active`: this account's provider is TravTrack and it
 * works. `hasData`: this account holds TravTrack data, so summary, export and
 * delete stay reachable even while TravTrack is off. `sources`: what this
 * server takes positions from (plan E9; additive, the version stays 1).
 * `diagnostics`: the server takes the phone's diagnostics log (spec
 * 2026-10-29-travtrack-diagnostics; additive).
 */
router.get(
  "/travtrack/capabilities",
  authenticate,
  travTrackTier("open"),
  route(async (req, res) => {
    const userId = req.userId!;
    const [offered, enabled, provider, hasData] = await Promise.all([
      travTrackOffered(),
      travTrackInstanceOn(),
      getLocationProvider(userId),
      holdsTravTrackData(userId),
    ]);
    res.json({
      version: 1,
      offered,
      enabled,
      active: provider.kind === "travtrack" && provider.status === "ok",
      hasData,
      sources: TRAVTRACK_SOURCES,
      diagnostics: true,
    });
  })
);

const configSchema = z.object({ enabled: z.boolean() }).strict();

router.get(
  "/travtrack/config",
  authenticate,
  travTrackTier("offered"),
  requireAdmin,
  route(async (_req, res) => {
    res.json(await travTrackConfig());
  })
);

router.patch(
  "/travtrack/config",
  authenticate,
  travTrackTier("offered"),
  requireWriteScope,
  rejectDemo,
  requireAdmin,
  route(async (req, res) => {
    res.json(await setTravTrackConfig(configSchema.parse(req.body)));
  })
);

router.use(pointRoutes);
router.use(zoneRoutes);
router.use(cleanupRoutes);
router.use(roadtripPreviewRoutes);
router.use(tourFromTrackRoutes);
router.use(placeRoutes);
router.use(timeAtPlacesRoutes);
router.use(dayRoutes);
router.use(daySourceRoutes);
router.use(legRoutes);
router.use(stopPlaceRoutes);
router.use(exportRoutes);
router.use(exploredRoutes);
router.use(monthRoutes);
router.use(importRoutes);
router.use(ingestTokenRoutes);
router.use(ingestSourceRoutes);
router.use(shareSnapshotRoutes);
router.use(viewRoutes);
router.use(photoRoutes);
router.use(diagnosticsRoutes);

export default router;
