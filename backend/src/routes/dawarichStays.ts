import { Router } from "express";
import { z } from "../schemas/zod";
import rateLimit from "express-rate-limit";
import { prisma } from "../db";
import type { Prisma } from "../prisma";
import { chargerNearby } from "../services/travtrack/visits/learnedKind";
import { authenticate, requireWriteScope, type AuthRequest } from "../middleware/auth";
import { rejectDemo } from "../middleware/demoGuard";
import { userOrIpKey, patAwareMax } from "../middleware/rateLimit";
import { AppError } from "../middleware/errorHandler";
import { reserveScan, scanStays } from "../services/dawarich/stays/scan";
import { requireConsentSource, staySourceStatus } from "../services/dawarich/stays/scanSource";
import { acceptStay, rejectStay } from "../services/dawarich/stays/review";
import { resolveCoveredStays } from "../services/dawarich/stays/coverage";
import { undoCovered } from "../services/suggestions/reconcile";
import { stayReviewSchema } from "../schemas/dawarichStays";
import { withStayTimes, withScanTimes } from "../services/dawarich/stays/times";
import { publicMarketCoverage } from "../services/dawarich/stays/publicCoverage";
import { startJob } from "../services/jobs/jobRegistry";
import { assertTravTrackDerivationAllowed } from "../services/locationEvidence/allowed";
import { rescanVisitDays, visitLookupStatus } from "../services/travtrack/visits/project";
import { searchCustomers } from "../services/dawarich/stays/customerSearch";
import { stayIdentityFor } from "../services/dawarich/stays/identity";
import { stayPlaceTypeFor } from "../services/dawarich/stays/placeType";
import { aiHelpAvailability, askStayAiHelp } from "../services/suggestionHelp/askStay";
import { aiHelpErrorOf } from "../services/suggestionHelp/httpError";
import { sendConfirmationRequired } from "../services/externalServices/useConsent";
import { useConfirmationSchema } from "../schemas/externalServices";

import {
  placesEnabled,
  requirePlacesEnabled,
  requireStaySuggestionsEnabled,
  nextStayScanAt,
} from "../services/dawarich/stays/availability";
import { staySuggestionsEnabled } from "../services/settings/suggestionSwitches";
import {
  matchesSource,
  sourceNames,
  SOURCE_FILTER,
  staySourcesOf,
} from "../services/dawarich/stays/staySource";

const router = Router();
/** A model request per click; 20 a minute is a person working through the inbox. */
const aiHelpLimiter = rateLimit({
  windowMs: 60_000,
  max: patAwareMax(20),
  keyGenerator: userOrIpKey,
  standardHeaders: true,
  legacyHeaders: false,
});
router.use(authenticate, requireWriteScope);
const user = (req: AuthRequest) => {
  if (!req.userId) throw new AppError("Not authenticated", 401);
  return req.userId;
};
const scanLimiter = rateLimit({
  windowMs: 60 * 60_000,
  max: patAwareMax(6),
  keyGenerator: userOrIpKey,
  standardHeaders: true,
  legacyHeaders: false,
});
/**
 * The per-card place identification (forgejo#305) reaches two public geocoders,
 * Immich and possibly a model. The geocoders throttle themselves for the whole
 * process; this caps what one account can ask for in the first place. A card
 * asks once when it comes into view, so 60 a minute is a fast scroll through
 * the inbox, not a script.
 */
const customerSearchLimiter = rateLimit({
  windowMs: 60_000,
  max: patAwareMax(60),
  keyGenerator: userOrIpKey,
  standardHeaders: true,
  legacyHeaders: false,
});
const identityLimiter = rateLimit({
  windowMs: 60_000,
  max: patAwareMax(60),
  keyGenerator: userOrIpKey,
  standardHeaders: true,
  legacyHeaders: false,
});
router.get("/settings", async (req: AuthRequest, res, next) => {
  try {
    const userId = user(req);
    const state = await prisma.dawarichStayScan.findUnique({ where: { userId } });
    // TravTrack accounts read TravTrack (connected while it is on); every
    // other provider the own Dawarich connection, as before.
    const { source, connected } = await staySourceStatus(userId);
    const places = await placesEnabled(userId);
    // The account-wide inbox switch (forgejo#306) outranks the scan's own consent.
    const suggestions = await staySuggestionsEnabled(userId);
    const pausedReason = !suggestions
      ? "suggestionsDisabled"
      : !state?.enabled
        ? "disabled"
        : !places
          ? "placesDisabled"
          : !connected
            ? source === "travtrack"
              ? "travTrackDisabled"
              : "connectionMissing"
            : null;
    const lookupWait = source === "travtrack" ? await visitLookupStatus(userId) : null;
    res.json({
      success: true,
      data: {
        ...withScanTimes(state),
        placesEnabled: places,
        pausedReason,
        nextScanAt: pausedReason ? null : nextStayScanAt().toISOString(),
        enabled: state?.enabled ?? false,
        connected,
        // Only a TravTrack account learns its source: a Dawarich account's
        // answer stays exactly what it was before TravTrack.
        ...(source === "travtrack" ? { source } : {}),
        // TravTrack only: the venue lookup behind stop suggestions did not answer and is
        // waiting before it asks again (forgejo#316 slice 2). Absent while it works.
        ...(lookupWait
          ? {
              visitLookupRetryAt: lookupWait.retryAt.toISOString(),
              visitLookupWaiting: lookupWait.waitingStops,
            }
          : {}),
        marketEnabled: state?.marketEnabled ?? false,
        venueEnabled: state?.venueEnabled ?? false,
        marketResult: publicMarketCoverage(state?.marketResult),
        result:
          state?.result === "running" && pausedReason
            ? "paused"
            : state?.result === "running" && (!state.leaseUntil || state.leaseUntil < new Date())
              ? "interrupted"
              : (state?.result ?? null),
      },
    });
  } catch (e) {
    next(e);
  }
});
router.patch("/settings", rejectDemo, async (req: AuthRequest, res, next) => {
  try {
    const userId = user(req);
    const patch = z
      .object({
        enabled: z.boolean().optional(),
        marketEnabled: z.boolean().optional(),
        venueEnabled: z.boolean().optional(),
      })
      .strict()
      .refine(
        (v) =>
          v.enabled !== undefined || v.marketEnabled !== undefined || v.venueEnabled !== undefined
      )
      .parse(req.body);
    const current = await prisma.dawarichStayScan.findUnique({ where: { userId } });
    const enabled = patch.enabled ?? current?.enabled ?? false;
    if ((patch.marketEnabled || patch.venueEnabled) && !enabled)
      throw new AppError("Enable own stay scan first", 409, "DAWARICH_SCAN_UNAVAILABLE");
    if (enabled && (patch.enabled || patch.marketEnabled || patch.venueEnabled)) {
      await requirePlacesEnabled(userId);
      await requireConsentSource(userId);
    }
    // Places are detected as whole areas by default (forgejo#318, owner
    // 2026-10-20): the stay scan's own switch is the consent, and switching it
    // on brings both area switches to on unless the request names them. While
    // the scan stays on, an area switch an expert turned off stays off.
    const switchingOn = patch.enabled === true && !current?.enabled;
    const areaDefaults = switchingOn
      ? { marketEnabled: patch.marketEnabled ?? true, venueEnabled: patch.venueEnabled ?? true }
      : {};
    const state = await prisma.dawarichStayScan.upsert({
      where: { userId },
      create: {
        userId,
        enabled,
        marketEnabled: patch.marketEnabled ?? enabled,
        venueEnabled: patch.venueEnabled ?? enabled,
      },
      // Invalidate an in-flight reservation across off/on consent changes.
      // Its delayed response may never write under a later consent.
      // Switching the scan off withdraws the map consents too; the next
      // switch-on sets them from the default above, which the switch's own
      // text discloses (Overpass is asked for ~5 km regions, never positions).
      update: {
        ...patch,
        ...areaDefaults,
        ...(patch.enabled === false ? { marketEnabled: false, venueEnabled: false } : {}),
        leaseUntil: null,
      },
    });
    res.json({ success: true, data: withScanTimes(state) });
  } catch (e) {
    next(e);
  }
});
router.post("/scan", rejectDemo, scanLimiter, async (req: AuthRequest, res, next) => {
  try {
    const { lookbackDays } = z
      .object({ lookbackDays: z.number().int().min(1).max(30).default(7) })
      .strict()
      .parse(req.body ?? {});
    const userId = user(req);
    await reserveScan(userId);
    const job = startJob("dawarichStays.scan", userId, () => scanStays(userId, { lookbackDays }));
    res.status(202).json({ success: true, data: { jobId: job.id } });
  } catch (e) {
    next(e);
  }
});
/**
 * Ask the last days' TravTrack stops about venues now (forgejo#316 slice 2).
 * A job: the lookups are throttled and may take minutes. Its result is the
 * run's counts, with `failed` naming the lookups a provider did not answer.
 */
router.post("/visits/scan", rejectDemo, scanLimiter, async (req: AuthRequest, res, next) => {
  try {
    const { lookbackDays } = z
      .object({ lookbackDays: z.number().int().min(1).max(30).default(7) })
      .strict()
      .parse(req.body ?? {});
    const userId = user(req);
    await assertTravTrackDerivationAllowed(userId);
    await requireStaySuggestionsEnabled(userId);
    await requirePlacesEnabled(userId);
    const consent = await prisma.dawarichStayScan.findUnique({
      where: { userId },
      select: { enabled: true },
    });
    if (!consent?.enabled) throw new AppError("Scan disabled", 409, "DAWARICH_SCAN_UNAVAILABLE");
    const job = startJob("travtrack.visitSuggestions", userId, () =>
      rescanVisitDays(userId, lookbackDays)
    );
    res.status(202).json({ success: true, data: { jobId: job.id } });
  } catch (e) {
    next(e);
  }
});
/** Rows the inbox list answers with; `meta.truncated` says when it was cut. */
const STAY_LIST_CAP = 200;
/** Rows read to find up to `STAY_LIST_CAP` matches of a source filter. */
const STAY_SOURCE_SCAN_CAP = 2000;
/** Read at answer time, so findings made before this rule get the preselection too. */
function withChargerNearby(row: { status: string; evidence: Prisma.JsonValue }) {
  const charger = row.status === "pending" ? chargerNearby(row.evidence) : null;
  const evidence = row.evidence as Prisma.JsonObject;
  return charger ? { evidence: { ...evidence, chargerNearby: charger } } : {};
}
router.get("/", async (req: AuthRequest, res, next) => {
  try {
    const userId = user(req);
    const { status, from, to, source } = z
      .object({
        // `invalidated`: a TravTrack finding whose history went before it was
        // accepted (E4). A Dawarich account never has one.
        status: z
          .enum(["pending", "accepted", "rejected", "covered", "invalidated"])
          .default("pending"),
        // A window, so the Companion can ask for one trip's stays (audit
        // 2026-10-23): a stay is in it when the two overlap.
        from: z.coerce.date().optional(),
        to: z.coerce.date().optional(),
        // A source filter (owner 2026-11-26): `smartList:<id>`, `plugin:<id>`, `calendar`, …
        source: z.string().regex(SOURCE_FILTER).optional(),
      })
      .parse(req.query);
    // Switched off (forgejo#306): no pending suggestions are offered, and none
    // is resolved either. The rows stay, and come back when it is switched on.
    // Answered rows remain readable — they are history, not suggestions.
    if (status === "pending" && !(await staySuggestionsEnabled(userId))) {
      res.json({ success: true, meta: { truncated: false }, data: [] });
      return;
    }
    // A visit logged after the last scan (live, on the phone) covers its
    // finding from that moment; the inbox must not offer it until the next scan.
    if (status === "pending") await resolveCoveredStays(userId);
    const rows = await prisma.dawarichStay.findMany({
      where: {
        userId,
        // A TravTrack finding mid-accept (E4) is still a question: a claim a
        // crash left behind is taken over by the next accept, so it must stay
        // reachable. Dawarich findings never commit `accepting`.
        status: status === "pending" ? { in: ["pending", "accepting"] } : status,
        ...(to ? { startAt: { lte: to } } : {}),
        ...(from ? { endAt: { gte: from } } : {}),
      },
      orderBy: [{ startAt: "desc" }, { id: "asc" }],
      // With a source filter the cap applies to the matches, not to the rows read before it.
      take: (source ? STAY_SOURCE_SCAN_CAP : STAY_LIST_CAP) + 1,
      include: { visit: { select: { id: true, placeId: true } } },
    });
    // A TravTrack finding made under an earlier source choice says so (E4);
    // a Dawarich row carries no new field.
    const rev = (
      await prisma.userSettings.findUnique({
        where: { userId },
        select: { locationProviderRev: true },
      })
    )?.locationProviderRev;
    const names = await sourceNames(userId);
    const matching = rows
      .slice(0, source ? STAY_SOURCE_SCAN_CAP : STAY_LIST_CAP)
      .map((row) => ({ row, sources: staySourcesOf(row, names) }))
      .filter(({ sources }) => !source || matchesSource(sources, source));
    const truncated =
      matching.length > STAY_LIST_CAP ||
      rows.length > (source ? STAY_SOURCE_SCAN_CAP : STAY_LIST_CAP);
    const sourced = matching.slice(0, STAY_LIST_CAP);
    res.json({
      success: true,
      meta: { truncated },
      data: sourced.map(({ row, sources }) => ({
        ...withStayTimes(row),
        ...withChargerNearby(row),
        source: sources[0],
        sources,
        ...(row.provider === "travtrack" && rev !== undefined && row.providerRev < rev
          ? { beforeSourceSwitch: true as const }
          : {}),
      })),
    });
  } catch (e) {
    next(e);
  }
});
/**
 * The review form's place and trip pickers. Bounded: an account with thousands
 * of places loaded every one on each inbox open. `q` narrows by name so a place
 * past the cap stays findable, and `truncated` says when the list was cut — a
 * picker that silently shows a subset is a picker that loses the right answer.
 */
const CHOICE_PLACES_CAP = 2000;
const CHOICE_TRIPS_CAP = 500;
const choicesQuery = z.object({ q: z.string().trim().max(200).optional() }).strict();
router.get("/choices", async (req: AuthRequest, res, next) => {
  try {
    const userId = user(req);
    const { q } = choicesQuery.parse(req.query);
    const name = q ? { contains: q, mode: "insensitive" as const } : undefined;
    const [places, trips] = await Promise.all([
      prisma.place.findMany({
        where: { userId, ...(name ? { name } : {}) },
        select: { id: true, name: true, lat: true, lon: true },
        // name is not unique; the id keeps the cut at the cap stable.
        orderBy: [{ name: "asc" }, { id: "asc" }],
        take: CHOICE_PLACES_CAP + 1,
      }),
      prisma.trip.findMany({
        where: { userId, ...(name ? { name } : {}) },
        select: { id: true, name: true },
        orderBy: [{ startDate: { sort: "desc", nulls: "last" } }, { id: "asc" }],
        take: CHOICE_TRIPS_CAP + 1,
      }),
    ]);
    res.json({
      success: true,
      data: {
        places: places.slice(0, CHOICE_PLACES_CAP),
        trips: trips.slice(0, CHOICE_TRIPS_CAP),
        truncated: {
          places: places.length > CHOICE_PLACES_CAP,
          trips: trips.length > CHOICE_TRIPS_CAP,
        },
      },
    });
  } catch (e) {
    next(e);
  }
});
/**
 * "Kunde wählen": a search over customers the server already holds (plugin places and the
 * stay's plugin candidates, calendar events kept in stay evidence, mail intake headers).
 * Read-only and outbound-free; the stay's position is compared here and never sent anywhere.
 */
const customerQuery = z
  .object({ q: z.string().trim().max(100).optional(), stayId: z.string().uuid().optional() })
  .strict()
  .refine((v) => v.q || v.stayId, { message: "q or stayId is required" });
router.get("/customers/search", customerSearchLimiter, async (req: AuthRequest, res, next) => {
  try {
    const userId = user(req);
    const input = customerQuery.parse(req.query);
    res.json({ success: true, data: await searchCustomers(userId, input) });
  } catch (e) {
    next(e);
  }
});
router.get("/:id/identity", identityLimiter, async (req: AuthRequest, res, next) => {
  try {
    const userId = user(req);
    const id = z.string().uuid().parse(req.params.id);
    // Off means no geocoder, Immich or model request on the stay's behalf.
    await requireStaySuggestionsEnabled(userId);
    res.json({ success: true, data: await stayIdentityFor(userId, id) });
  } catch (e) {
    next(e);
  }
});
router.get("/:id/place-type", identityLimiter, async (req: AuthRequest, res, next) => {
  try {
    const userId = user(req);
    const id = z.string().uuid().parse(req.params.id);
    await requireStaySuggestionsEnabled(userId);
    res.json({ success: true, data: await stayPlaceTypeFor(userId, id) });
  } catch (e) {
    next(e);
  }
});
/**
 * "KI fragen" (forgejo#439 phase 2): whether the button may show, and the ask.
 * The answer is advice for the card — nothing here writes. A first use (or a
 * changed target) answers 409 CONFIRMATION_REQUIRED with what WOULD be sent.
 */
router.get("/ai-help/availability", async (req: AuthRequest, res, next) => {
  try {
    res.json({ success: true, data: await aiHelpAvailability(user(req)) });
  } catch (e) {
    next(e);
  }
});
router.post("/:id/ai-help", rejectDemo, aiHelpLimiter, async (req: AuthRequest, res, next) => {
  try {
    const userId = user(req);
    const id = z.string().uuid().parse(req.params.id);
    const body = z
      .object({ confirmation: useConfirmationSchema.optional() })
      .strict()
      .parse(req.body ?? {});
    await requireStaySuggestionsEnabled(userId);
    const outcome = await askStayAiHelp(userId, id, body.confirmation);
    if (outcome.kind === "confirm") return sendConfirmationRequired(res, outcome.disclosure);
    res.json({ success: true, data: { answer: outcome.answer, provider: outcome.provider } });
  } catch (e) {
    next(aiHelpErrorOf(e));
  }
});
router.post("/:id/accept", rejectDemo, async (req: AuthRequest, res, next) => {
  try {
    const id = z.string().uuid().parse(req.params.id);
    // Accepting completes an address from the geocoder — an outbound call the
    // switched-off feature must not make.
    await requireStaySuggestionsEnabled(user(req));
    const row = await acceptStay(user(req), id, stayReviewSchema.parse(req.body));
    res.json({ success: true, data: withStayTimes(row) });
  } catch (e) {
    next(e);
  }
});
router.post("/:id/reject", rejectDemo, async (req: AuthRequest, res, next) => {
  try {
    z.object({})
      .strict()
      .parse(req.body ?? {});
    await requireStaySuggestionsEnabled(user(req));
    await rejectStay(user(req), z.string().uuid().parse(req.params.id));
    res.json({ success: true });
  } catch (e) {
    next(e);
  }
});
// Take a `covered` back (forgejo#439): the finding is a question again, and
// the "already recorded" rule never closes it a second time.
router.post("/:id/reopen", rejectDemo, async (req: AuthRequest, res, next) => {
  try {
    z.object({})
      .strict()
      .parse(req.body ?? {});
    const id = z.string().uuid().parse(req.params.id);
    if (!(await undoCovered(user(req), "stay", id)))
      throw new AppError("Covered stay not found", 404, "STAY_NOT_COVERED");
    res.json({ success: true });
  } catch (e) {
    next(e);
  }
});
export default router;
