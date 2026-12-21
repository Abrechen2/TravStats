import { Router, type NextFunction, type Response } from "express";
import { z } from "zod";

import { authenticate, requireWriteScope, type AuthRequest } from "../middleware/auth";
import { rejectDemoWrites } from "../middleware/demoGuard";
import { shareConsentRequestLimiter, shareLinkLimiter } from "../middleware/sharingRateLimit";
import {
  linkCompanion,
  listLinkableCompanions,
  unlinkCompanion,
} from "../services/sharing/companionLink";
import {
  decideConsent,
  listConsents,
  requestConsent,
  withdrawConsent,
} from "../services/sharing/consent";
import { countReceivedOffers } from "../services/sharing/federation/offerInbox";
import { countConnectionRequests } from "../services/sharing/federation/connections/view";
import { countPlanInvites } from "../services/sharing/federation/plans/memberServe";
import { inboxCount, listNoticePage, markNoticeRead } from "../services/sharing/notices";
import { listPendingItems, pendingItemCount } from "../services/sharing/pending/view";
import { decidePending } from "../services/sharing/pending/decide";
import { businessHoldTripCount, listBusinessHolds } from "../services/sharing/business/view";
import {
  keepBusinessPrivate,
  releaseBusinessHolds,
  setTripBusinessMode,
  tripBusinessMode,
} from "../services/sharing/business/decide";
import { BUSINESS_MODES, type BusinessMode } from "../services/sharing/business/gate";
import {
  SHARE_CHANGES_MODES,
  setShareChangesMode,
  shareChangesMode,
  type ShareChangesMode,
} from "../services/sharing/pending/mode";
import { leaveGroup, shareTrip, tripSharingView } from "../services/sharing/shareTrip";
import { linkCandidates, linkTrip, previewLink } from "../services/sharing/linkExisting";
import { localBulkPairs } from "../services/sharing/bulkLink";
import { resyncAllLinkedTrips, resyncLinkedTrip } from "../services/sharing/resyncMissing";
import {
  declineProposal,
  linkProposal,
  previewProposal,
  proposableTrips,
  proposalBulkPairs,
  proposalCandidates,
  proposeLink,
  receivedProposals,
  sentProposals,
} from "../services/sharing/linkProposals";
import {
  bulkLocalQuerySchema,
  proposableQuerySchema,
  proposalIdSchema,
  proposalLinkBodySchema,
  proposalPreviewBodySchema,
  proposeBodySchema,
  linkBodySchema,
  linkCandidatesQuerySchema,
  linkPreviewBodySchema,
} from "../schemas/sharingLink";
import { deleteOwnCopy, undoNotice } from "../services/sharing/undo";
import { resolveDuplicate } from "../services/sharing/duplicateNotice";
import { linkIdenticalTwins } from "../services/sharing/twinBulk";
import { resolveConflict } from "../services/sharing/federation/conflicts";
import {
  linkRemoteCompanion,
  markNotSameLocal,
  markNotSameRemote,
  tripCompanionDuplicates,
} from "../services/sharing/remoteCompanion";
import { receivedTrips, markReceivedTripsSeen } from "../services/sharing/receivedTrips";
import {
  personTypePrefs,
  setPersonTypePrefs,
  type TypePrefPerson,
} from "../services/sharing/typePrefs";

/**
 * `/api/v1/sharing` — shared trips, phases S1 and S2 (design
 * `docs/superpowers/specs/2026-10-09-trip-sharing-design.md`): consent between
 * two accounts, a companion linked to an account, a trip copied into a linked
 * companion's account, and leaving a share group again.
 *
 * Enveloped (`{success, data}`, ADR 0001). Every lookup is scoped to the
 * caller: an id of another account's consent, companion, trip or notice
 * answers exactly like an id that does not exist. The shared demo account
 * (every visitor of a public instance at once) may read but not share.
 */
const router = Router();
router.use(authenticate);
router.use(requireWriteScope);
router.use(rejectDemoWrites);

const idSchema = z.string().min(1).max(100);
export const consentRequestSchema = z
  .object({ username: z.string().trim().min(1).max(100) })
  .strict();
export const companionLinkSchema = z.object({ userId: idSchema }).strict();
export const shareTripSchema = z.object({ companionId: idSchema }).strict();
/** One person, one companion (2026-11-24): a companion linked to — or told apart from — a pairing. */
export const companionRemoteSchema = z.object({ remoteId: idSchema }).strict();
/** "Not the same person": a person on another server, or a member of this one. */
export const companionNotSameSchema = z.union([companionRemoteSchema, companionLinkSchema]);
/** F-S4d: a conflict is answered with the other side's value or one's own. */
/** A pending change's id: the row's, or `<row id>.<fact group>` for one group of an update. */
const pendingChangeIdSchema = z.string().min(1).max(160);
export const pendingDecideSchema = z
  .object({
    changeIds: z.array(pendingChangeIdSchema).min(1).max(500).optional(),
    /** reject only what is STILL moot when the lock is held (the inbox's "close moot"). */
    onlyMoot: z.boolean().optional(),
  })
  .strict();
export const shareChangesModeSchema = z
  .object({ mode: z.enum(SHARE_CHANGES_MODES as [ShareChangesMode, ...ShareChangesMode[]]) })
  .strict();

export const businessHoldIdsSchema = z
  .object({ holdIds: z.array(z.string().uuid()).min(1).max(500) })
  .strict();
export const businessModeSchema = z
  .object({ mode: z.enum(BUSINESS_MODES as [BusinessMode, ...BusinessMode[]]) })
  .strict();

export const resolveConflictSchema = z.object({ choice: z.enum(["mine", "theirs"]) }).strict();
/** "Possibly a duplicate": link the copy with the reader's own entry, or keep both. */
export const resolveDuplicateSchema = z.object({ choice: z.enum(["link", "keep"]) }).strict();

type Handler = (req: AuthRequest, res: Response) => Promise<void>;
const handle =
  (fn: Handler) =>
  async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      await fn(req, res);
    } catch (err) {
      next(err);
    }
  };

router.get(
  "/consents",
  handle(async (req, res) => {
    res.json({ success: true, data: await listConsents(req.userId!) });
  })
);

router.post(
  "/consents",
  shareConsentRequestLimiter,
  handle(async (req, res) => {
    const { username } = consentRequestSchema.parse(req.body ?? {});
    res.status(201).json({ success: true, data: await requestConsent(req.userId!, username) });
  })
);

router.post(
  "/consents/:id/accept",
  handle(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    res.json({ success: true, data: await decideConsent(req.userId!, id, "accepted") });
  })
);

router.post(
  "/consents/:id/decline",
  handle(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    res.json({ success: true, data: await decideConsent(req.userId!, id, "declined") });
  })
);

router.post(
  "/consents/:id/withdraw",
  handle(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    res.json({ success: true, data: await withdrawConsent(req.userId!, id) });
  })
);

/** "Orte teilen" / "Dokumente teilen" for one sharing person (2026-11-29). */
export const typePrefsBodySchema = z
  .object({ places: z.boolean().optional(), documents: z.boolean().optional() })
  .strict();
const typePrefPerson = (kind: string, id: string): TypePrefPerson =>
  kind === "remote"
    ? { kind: "remote", remoteId: idSchema.parse(id) }
    : { kind: "local", userId: idSchema.parse(id) };
const typePrefKind = z.enum(["local", "remote"]);

router.get(
  "/type-prefs/:kind/:id",
  handle(async (req, res) => {
    const kind = typePrefKind.parse(req.params.kind);
    const person = typePrefPerson(kind, req.params.id);
    res.json({ success: true, data: await personTypePrefs(req.userId!, person) });
  })
);

router.put(
  "/type-prefs/:kind/:id",
  handle(async (req, res) => {
    const kind = typePrefKind.parse(req.params.kind);
    const person = typePrefPerson(kind, req.params.id);
    const patch = typePrefsBodySchema.parse(req.body ?? {});
    res.json({ success: true, data: await setPersonTypePrefs(req.userId!, person, patch) });
  })
);

router.get(
  "/companions",
  handle(async (req, res) => {
    res.json({ success: true, data: await listLinkableCompanions(req.userId!) });
  })
);

router.put(
  "/companions/:id/link",
  handle(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const { userId } = companionLinkSchema.parse(req.body ?? {});
    res.json({ success: true, data: await linkCompanion(req.userId!, id, userId) });
  })
);

router.delete(
  "/companions/:id/link",
  handle(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    res.json({ success: true, data: await unlinkCompanion(req.userId!, id) });
  })
);

router.put(
  "/companions/:id/remote-link",
  handle(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const { remoteId } = companionRemoteSchema.parse(req.body ?? {});
    res.json({ success: true, data: await linkRemoteCompanion(req.userId!, id, remoteId) });
  })
);

router.post(
  "/companions/:id/not-same",
  handle(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const body = companionNotSameSchema.parse(req.body ?? {});
    if ("remoteId" in body) await markNotSameRemote(req.userId!, id, body.remoteId);
    else await markNotSameLocal(req.userId!, id, body.userId);
    res.json({ success: true, data: { ok: true } });
  })
);

router.get(
  "/trips/:tripId/companion-duplicates",
  handle(async (req, res) => {
    const tripId = idSchema.parse(req.params.tripId);
    res.json({
      success: true,
      data: { duplicates: await tripCompanionDuplicates(req.userId!, tripId) },
    });
  })
);

/** Trips shared with the caller they have not looked at yet: the dashboard banner and the nav dot. */
router.get(
  "/received-trips",
  handle(async (req, res) => {
    res.json({ success: true, data: await receivedTrips(req.userId!) });
  })
);

router.post(
  "/received-trips/seen",
  handle(async (req, res) => {
    await markReceivedTripsSeen(req.userId!);
    res.json({ success: true, data: { ok: true } });
  })
);

router.get(
  "/trips/:tripId",
  handle(async (req, res) => {
    const tripId = idSchema.parse(req.params.tripId);
    res.json({ success: true, data: await tripSharingView(req.userId!, tripId) });
  })
);

router.post(
  "/trips/:tripId/share",
  handle(async (req, res) => {
    const tripId = idSchema.parse(req.params.tripId);
    const { companionId } = shareTripSchema.parse(req.body ?? {});
    res.json({ success: true, data: await shareTrip(req.userId!, tripId, companionId) });
  })
);

/** Linking an existing copy (forgejo#440): candidates, the dry run, the link. */
router.get(
  "/trips/:tripId/link-candidates",
  handle(async (req, res) => {
    const tripId = idSchema.parse(req.params.tripId);
    const { userId } = linkCandidatesQuerySchema.parse(req.query ?? {});
    res.json({ success: true, data: await linkCandidates(req.userId!, tripId, userId) });
  })
);

router.post(
  "/trips/:tripId/link-preview",
  shareLinkLimiter,
  handle(async (req, res) => {
    const tripId = idSchema.parse(req.params.tripId);
    const body = linkPreviewBodySchema.parse(req.body ?? {});
    res.json({
      success: true,
      data: await previewLink(req.userId!, tripId, body.userId, body.targetTripId),
    });
  })
);

router.post(
  "/trips/:tripId/link",
  shareLinkLimiter,
  handle(async (req, res) => {
    const tripId = idSchema.parse(req.params.tripId);
    const body = linkBodySchema.parse(req.body ?? {});
    res.json({
      success: true,
      data: await linkTrip(
        req.userId!,
        tripId,
        body.userId,
        body.targetTripId,
        body.decision,
        body.choices,
        body.add
      ),
    });
  })
);

/** "Fehlende Einträge nachholen" (rc.52): send again what one side of a linked trip lacks. */
router.post(
  "/trips/:tripId/resync",
  shareLinkLimiter,
  handle(async (req, res) => {
    const tripId = idSchema.parse(req.params.tripId);
    res.json({ success: true, data: await resyncLinkedTrip(req.userId!, tripId) });
  })
);

/** The same for every shared trip of the caller (the bulk repair after a bulk link). */
router.post(
  "/resync",
  shareLinkLimiter,
  handle(async (req, res) => {
    res.json({ success: true, data: { trips: await resyncAllLinkedTrips(req.userId!) } });
  })
);

/** "Alle passenden Reisen verknüpfen": every trip pair with another account (UAT 2026-11-27). */
router.get(
  "/link-bulk",
  handle(async (req, res) => {
    const { userId } = bulkLocalQuerySchema.parse(req.query ?? {});
    res.json({ success: true, data: await localBulkPairs(req.userId!, userId) });
  })
);

/**
 * Local link proposals (Codex P1, 2026-11-27): A proposes one of A's trips; B lists candidates
 * among B's own trips, previews and links (or declines) in B's inbox; A sees only the status.
 */
router.post(
  "/trips/:tripId/link-proposal",
  shareLinkLimiter,
  handle(async (req, res) => {
    const tripId = idSchema.parse(req.params.tripId);
    const { userId } = proposeBodySchema.parse(req.body ?? {});
    res.json({ success: true, data: await proposeLink(req.userId!, tripId, userId) });
  })
);

router.get(
  "/link-proposals/sent",
  handle(async (req, res) => {
    res.json({ success: true, data: await sentProposals(req.userId!) });
  })
);

router.get(
  "/link-proposals/received",
  handle(async (req, res) => {
    res.json({ success: true, data: await receivedProposals(req.userId!) });
  })
);

router.get(
  "/link-proposals/proposable",
  handle(async (req, res) => {
    const { userId } = proposableQuerySchema.parse(req.query ?? {});
    res.json({ success: true, data: await proposableTrips(req.userId!, userId) });
  })
);

router.get(
  "/link-proposals/bulk",
  handle(async (req, res) => {
    res.json({ success: true, data: await proposalBulkPairs(req.userId!) });
  })
);

router.get(
  "/link-proposals/:id/candidates",
  handle(async (req, res) => {
    const id = proposalIdSchema.parse(req.params.id);
    res.json({ success: true, data: await proposalCandidates(req.userId!, id) });
  })
);

router.post(
  "/link-proposals/:id/preview",
  shareLinkLimiter,
  handle(async (req, res) => {
    const id = proposalIdSchema.parse(req.params.id);
    const { tripId } = proposalPreviewBodySchema.parse(req.body ?? {});
    res.json({ success: true, data: await previewProposal(req.userId!, id, tripId) });
  })
);

router.post(
  "/link-proposals/:id/link",
  shareLinkLimiter,
  handle(async (req, res) => {
    const id = proposalIdSchema.parse(req.params.id);
    const body = proposalLinkBodySchema.parse(req.body ?? {});
    res.json({
      success: true,
      data: await linkProposal(req.userId!, id, body.tripId, body.decision, body.choices, body.add),
    });
  })
);

router.post(
  "/link-proposals/:id/decline",
  handle(async (req, res) => {
    const id = proposalIdSchema.parse(req.params.id);
    await declineProposal(req.userId!, id);
    res.json({ success: true, data: { declined: true } });
  })
);

router.post(
  "/trips/:tripId/leave",
  handle(async (req, res) => {
    const tripId = idSchema.parse(req.params.tripId);
    res.json({ success: true, data: await leaveGroup(req.userId!, tripId) });
  })
);

router.get(
  "/notices",
  handle(async (req, res) => {
    res.json({ success: true, data: await listNoticePage(req.userId!) });
  })
);

router.post(
  "/notices/:id/read",
  handle(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    await markNoticeRead(req.userId!, id);
    res.json({ success: true, data: { read: true } });
  })
);

router.post(
  "/notices/:id/undo",
  handle(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    res.json({ success: true, data: await undoNotice(req.userId!, id) });
  })
);

router.post(
  "/notices/:id/resolve",
  handle(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const { choice } = resolveConflictSchema.parse(req.body ?? {});
    res.json({ success: true, data: await resolveConflict(req.userId!, id, choice) });
  })
);

router.post(
  "/notices/:id/duplicate",
  handle(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const { choice } = resolveDuplicateSchema.parse(req.body ?? {});
    res.json({ success: true, data: await resolveDuplicate(req.userId!, id, choice) });
  })
);

/** "Merge all identical" (forgejo#453): the open twin notices whose two entries are the same. */
router.post(
  "/notices/twins/link-identical",
  handle(async (req, res) => {
    res.json({ success: true, data: await linkIdenticalTwins(req.userId!) });
  })
);

router.post(
  "/notices/:id/delete-copy",
  handle(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    res.json({ success: true, data: await deleteOwnCopy(req.userId!, id) });
  })
);

/**
 * Changes another member made to a linked trip, held for confirmation (owner, 2026-11-28): one
 * item per trip and sender. `apply-all` takes every change but downgrades and deletes; a body with
 * `changeIds` takes exactly those.
 */
router.get(
  "/pending",
  handle(async (req, res) => {
    res.json({ success: true, data: { items: await listPendingItems(req.userId!) } });
  })
);

router.get(
  "/pending/settings",
  handle(async (req, res) => {
    res.json({ success: true, data: await shareChangesMode(req.userId!) });
  })
);

router.put(
  "/pending/settings",
  handle(async (req, res) => {
    const { mode } = shareChangesModeSchema.parse(req.body ?? {});
    await setShareChangesMode(req.userId!, mode);
    res.json({ success: true, data: { mode, explicit: true } });
  })
);

router.post(
  "/pending/:id/apply-all",
  handle(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const { changeIds } = pendingDecideSchema.parse(req.body ?? {});
    res.json({ success: true, data: await decidePending(req.userId!, id, "apply", changeIds) });
  })
);

router.post(
  "/pending/:id/reject-all",
  handle(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const { changeIds, onlyMoot } = pendingDecideSchema.parse(req.body ?? {});
    res.json({
      success: true,
      data: await decidePending(req.userId!, id, "reject", changeIds, onlyMoot),
    });
  })
);

router.post(
  "/pending/:id/changes/:changeId/apply",
  handle(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const changeId = pendingChangeIdSchema.parse(req.params.changeId);
    res.json({ success: true, data: await decidePending(req.userId!, id, "apply", [changeId]) });
  })
);

router.post(
  "/pending/:id/changes/:changeId/reject",
  handle(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const changeId = pendingChangeIdSchema.parse(req.params.changeId);
    res.json({ success: true, data: await decidePending(req.userId!, id, "reject", [changeId]) });
  })
);

/**
 * Business place visits held back from a linked trip (owner, 2026-12-04): one entry per trip, the
 * author answers each visit — "Freigeben" shares exactly it, "Privat lassen" is remembered.
 */
router.get(
  "/business-holds",
  handle(async (req, res) => {
    res.json({ success: true, data: { trips: await listBusinessHolds(req.userId!) } });
  })
);

router.post(
  "/business-holds/release",
  handle(async (req, res) => {
    const { holdIds } = businessHoldIdsSchema.parse(req.body ?? {});
    res.json({ success: true, data: await releaseBusinessHolds(req.userId!, holdIds) });
  })
);

router.post(
  "/business-holds/keep-private",
  handle(async (req, res) => {
    const { holdIds } = businessHoldIdsSchema.parse(req.body ?? {});
    res.json({ success: true, data: await keepBusinessPrivate(req.userId!, holdIds) });
  })
);

/** "Geschäftliche Besuche: immer teilen / nie teilen / fragen" for the caller's trip's group. */
router.get(
  "/trips/:tripId/business-mode",
  handle(async (req, res) => {
    const tripId = idSchema.parse(req.params.tripId);
    res.json({ success: true, data: await tripBusinessMode(req.userId!, tripId) });
  })
);

router.put(
  "/trips/:tripId/business-mode",
  handle(async (req, res) => {
    const tripId = idSchema.parse(req.params.tripId);
    const { mode } = businessModeSchema.parse(req.body ?? {});
    res.json({ success: true, data: await setTripBusinessMode(req.userId!, tripId, mode) });
  })
);

/** The inbox badge's share. Unlimited: the navigation polls it; two counts. */
router.get(
  "/inbox/count",
  handle(async (req, res) => {
    // `remoteOffers` is already inside `count`; it is named so a client that counted them itself
    // can stop (its presence is the signal).
    const [local, pendingItems, remoteOffers, connectionRequests, planInvites, businessHolds] =
      await Promise.all([
        inboxCount(req.userId!),
        pendingItemCount(req.userId!),
        countReceivedOffers(req.userId!),
        countConnectionRequests(req.userId!),
        countPlanInvites(req.userId!),
        businessHoldTripCount(req.userId!),
      ]);
    res.json({
      success: true,
      data: {
        count:
          local + pendingItems + remoteOffers + connectionRequests + planInvites + businessHolds,
        pendingItems,
        businessHolds,
        remoteOffers,
        connectionRequests,
        planInvites,
      },
    });
  })
);

export default router;
