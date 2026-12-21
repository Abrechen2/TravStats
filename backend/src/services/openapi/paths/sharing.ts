/**
 * Shared trips, phase S1 (`routes/sharing.ts`, design
 * `docs/superpowers/specs/2026-10-09-trip-sharing-design.md`). Enveloped.
 */

import { z } from "zod";

import { registry } from "../registry";
import { errorContent } from "./shared";
import {
  companionLinkSchema,
  consentRequestSchema,
  resolveConflictSchema,
  resolveDuplicateSchema,
  shareTripSchema,
} from "../../../routes/sharing";
import { CONSENT_STATUSES, SHARE_ENTITY_TYPES, SHARE_NOTICE_KINDS } from "../../../schemas/sharing";
import type { ShareEntity } from "../../sharing/shareTypes";

const tags = ["Sharing"];
const err = (description: string) => ({ description, content: errorContent });
const ok = (description: string, data: z.ZodTypeAny) => ({
  description,
  content: {
    "application/json": { schema: z.object({ success: z.literal(true), data }) },
  },
});
const instant = z.string().datetime();

const person = z.object({
  id: z.string(),
  username: z.string(),
  displayName: z.string().describe("First and last name, or the username when neither is set"),
});

const consent = z.object({
  id: z.string(),
  status: z.enum(["pending", "accepted", "declined", "withdrawn"]),
  createdAt: instant,
  decidedAt: instant.nullable(),
  person: person.describe("The other side of the pair"),
});

const linkable = z.object({ id: z.string(), name: z.string(), linkedUser: person.nullable() });
const counts = z.object({
  flights: z.number().int(),
  lodgingStays: z.number().int(),
  cruises: z.number().int(),
  railJourneys: z.number().int(),
  busJourneys: z.number().int(),
  ferryJourneys: z.number().int(),
  rentals: z.number().int(),
  stops: z.number().int(),
});
const notice = z.object({
  id: z.string(),
  kind: z.enum(SHARE_NOTICE_KINDS),
  entityType: z.enum(SHARE_ENTITY_TYPES as ["trip", ...ShareEntity[]]).nullable(),
  entityKey: z
    .string()
    .nullable()
    .describe("For `trip` notices the caller's own trip id; null for entry notices"),
  after: z
    .object({
      possibleDuplicate: z
        .object({
          entryId: z.string().describe("The caller's own entry that may be the same one"),
          tripId: z.string(),
          tripName: z.string(),
          resolved: z
            .enum(["linked", "kept"])
            .optional()
            .describe("Set once answered through `/duplicate`; absent while open"),
        })
        .optional()
        .describe(
          "On a `created` notice: a copy arrived that may be an entry the caller already holds"
        ),
      resolution: z
        .enum(["mine", "theirs", "settled"])
        .optional()
        .describe(
          "On a `conflict` notice the caller answered: which value; `settled` when the copy already held the other one"
        ),
    })
    .passthrough()
    .nullable()
    .describe("The notice's own record; its keys depend on `kind`"),
  createdAt: instant,
  readAt: instant.nullable(),
  undoneAt: instant
    .nullable()
    .describe(
      "When the caller undid this change (S2); on a `deleted` notice, when the caller's own copy was found deleted — clients stop offering delete-copy"
    ),
  waitingForPeer: z
    .boolean()
    .describe(
      "An open twin notice whose caller holds the smaller key: only the other side can link"
    ),
  identicalTwin: z
    .boolean()
    .describe("An open, linkable twin notice whose two entries are the same by name and day"),
  actor: person.nullable(),
  remoteActor: z
    .object({
      displayName: z.string(),
      origin: z.string(),
      via: z.string().optional().describe("The server that relayed it, when not the author's own"),
    })
    .nullable()
    .describe("A person on another server who made the change; null for a change made here"),
  changes: z
    .array(
      z.object({
        field: z.string().describe("The fact's name; a house fact is `lodging.<name>`"),
        before: z.unknown().describe("Display value: `{kind, value}` in the API's time shapes"),
        after: z.unknown(),
      })
    )
    .describe(
      "For `updated`: every changed fact, old and new value; for `conflict`: the caller's value, then the other side's"
    ),
});

const idParam = z.object({ id: z.string() });
const tripParam = z.object({ tripId: z.string() });
const json = <T extends z.ZodTypeAny>(schema: T) => ({
  content: { "application/json": { schema } },
});
const consentNotFound = err("`SHARE_CONSENT_NOT_FOUND`: no consent of the caller under that id");

registry.registerPath({
  method: "get",
  path: "/sharing/consents",
  summary: "The caller's consents, both directions",
  tags,
  responses: {
    200: ok(
      "Incoming (asked of the caller) and outgoing (asked by the caller), newest first",
      z.object({ incoming: z.array(consent), outgoing: z.array(consent) })
    ),
  },
});

registry.registerPath({
  method: "post",
  path: "/sharing/consents",
  summary: "Ask an account on this server for consent to share trips into it",
  description:
    "A declined or withdrawn pair is asked again. Limited to 30 requests an hour per user.",
  tags,
  request: { body: json(consentRequestSchema) },
  responses: {
    201: ok("The pending consent", consent),
    400: err("`SHARE_SELF`: the caller's own username; or invalid input"),
    404: err("`SHARE_USER_NOT_FOUND`: no active account of that name on this server"),
    409: err("`SHARE_CONSENT_DUPLICATE`: already pending or accepted (`status` says which)"),
  },
});

for (const action of ["accept", "decline"] as const) {
  registry.registerPath({
    method: "post",
    path: `/sharing/consents/{id}/${action}`,
    summary: action === "accept" ? "Accept a consent request" : "Decline a consent request",
    description: "Only the asked account answers, and only while the request is pending.",
    tags,
    request: { params: idParam },
    responses: {
      200: ok("The answered consent", consent),
      404: consentNotFound,
      409: err("`SHARE_CONSENT_NOT_PENDING`: already answered (`status` says how)"),
    },
  });
}

registry.registerPath({
  method: "post",
  path: "/sharing/consents/{id}/withdraw",
  summary: "Withdraw a consent (either side)",
  description: "Copies already made stay as independent trips; further shares are refused.",
  tags,
  request: { params: idParam },
  responses: { 200: ok("The withdrawn consent", consent), 404: consentNotFound },
});

registry.registerPath({
  method: "get",
  path: "/sharing/companions",
  summary: "The caller's companions with their account link",
  tags,
  responses: {
    200: ok(
      "Companions, and the accounts that accepted the caller's consent request",
      z.object({ companions: z.array(linkable), linkableUsers: z.array(person) })
    ),
  },
});

registry.registerPath({
  method: "put",
  path: "/sharing/companions/{id}/link",
  summary: "Link a companion to an account",
  tags,
  request: { params: idParam, body: json(companionLinkSchema) },
  responses: {
    200: ok("The linked companion", linkable),
    400: err("`SHARE_SELF`: the caller's own account"),
    403: err("`SHARE_CONSENT_REQUIRED`: that account has not accepted sharing from the caller"),
    404: err("`COMPANION_NOT_FOUND`"),
    409: err("`SHARE_COMPANION_ALREADY_LINKED`: another companion is linked to that account"),
  },
});

registry.registerPath({
  method: "delete",
  path: "/sharing/companions/{id}/link",
  summary: "Unlink a companion from its account",
  tags,
  request: { params: idParam },
  responses: { 200: ok("The unlinked companion", linkable), 404: err("`COMPANION_NOT_FOUND`") },
});

registry.registerPath({
  method: "get",
  path: "/sharing/trips/{tripId}",
  summary: "Who shares this trip, and with whom it could be shared",
  tags,
  request: { params: tripParam },
  responses: {
    200: ok(
      "The trip's people with their sharing state",
      z.object({
        groupId: z.string().nullable(),
        bookingTotals: z
          .array(
            z.object({
              member: person,
              totals: z.array(z.object({ currency: z.string(), amount: z.number() })),
            })
          )
          .describe("The other members' booking totals for their trip of the group, read-only"),
        people: z
          .array(
            z.object({
              key: z.string(),
              companionId: z.string().nullable(),
              name: z.string(),
              account: person.nullable(),
              consent: z.enum(["none", ...CONSENT_STATUSES]),
              member: z.boolean(),
              receivesChanges: z
                .boolean()
                .nullable()
                .describe("Members only: whether changes travel between the caller and them"),
              shareBlockedBy: z
                .enum([
                  "notLinked",
                  "consentMissing",
                  "consentPending",
                  "groupConsentMissing",
                  "alreadyMember",
                  "accountInactive",
                ])
                .nullable(),
              nameMatches: z
                .array(z.object({ id: z.string(), name: z.string(), onTrip: z.boolean() }))
                .describe(
                  "A member who is none of the caller's companions: the caller's unlinked companions of the same name, for the question \"Ist das <Name>?\""
                ),
              remoteLinked: z
                .boolean()
                .describe("A companion linked to a person on another server, listed there instead"),
            })
          )
          .describe("Every companion of the trip, then every group member who is none of them"),
        linkableUsers: z
          .array(person)
          .describe("Accounts that accepted the caller's consent request"),
      })
    ),
    404: err("`TRIP_NOT_FOUND`"),
  },
});

registry.registerPath({
  method: "post",
  path: "/sharing/trips/{tripId}/share",
  summary: "Share a trip with a linked companion",
  description:
    "One transaction: copies the trip and every flight, stay, cruise, rail ride, bus ride, ferry crossing, rental and " +
    "timeline stop into the companion's account — facts only — and joins both copies in a " +
    "share group. Idempotent: entries the other account already holds are not copied again.",
  tags,
  request: { params: tripParam, body: json(shareTripSchema) },
  responses: {
    200: ok(
      "What was created in the other account",
      z.object({ groupId: z.string(), tripCreated: z.boolean(), created: counts })
    ),
    403: err(
      "`SHARE_CONSENT_REQUIRED`, or `SHARE_GROUP_CONSENT_REQUIRED` when another member of the group has no accepted consent with that account"
    ),
    404: err("`TRIP_NOT_FOUND` or `COMPANION_NOT_FOUND`"),
    409: err("`SHARE_COMPANION_NOT_LINKED`"),
  },
});

registry.registerPath({
  method: "post",
  path: "/sharing/trips/{tripId}/leave",
  summary: "Leave a trip's share group",
  description: "The caller's copy stays as an ordinary trip; the other members get a notice.",
  tags,
  request: { params: tripParam },
  responses: {
    200: ok("Left", z.object({ left: z.literal(true) })),
    404: err("`TRIP_NOT_FOUND`"),
    409: err("`SHARE_TRIP_NOT_SHARED`"),
  },
});

registry.registerPath({
  method: "get",
  path: "/sharing/notices",
  summary: "Notices about shared trips, newest first (up to 200)",
  tags,
  responses: {
    200: ok(
      "Notices",
      z.object({
        notices: z.array(notice),
        total: z.number().int().describe("Every notice the account holds"),
        shown: z.number().int().describe("How many notices this capped answer carries"),
        cap: z.number().int().describe("The most notices one answer carries"),
        unreadTotal: z
          .number()
          .int()
          .describe(
            "Unread, not undone notices, uncapped — the notices' share of `/sharing/inbox/count`"
          ),
      })
    ),
  },
});

registry.registerPath({
  method: "post",
  path: "/sharing/notices/{id}/read",
  summary: "Mark a sharing notice read",
  tags,
  request: { params: idParam },
  responses: {
    200: ok("Read", z.object({ read: z.boolean() })),
    404: err("`SHARE_NOTICE_NOT_FOUND`"),
  },
});

registry.registerPath({
  method: "post",
  path: "/sharing/notices/{id}/undo",
  summary: "Undo another member's change, or a move-in, on the caller's own copy",
  description:
    "Restores the values the change replaced, on the caller's copy only, when the copy still " +
    "holds exactly what the change wrote. The undo is a change by the caller and propagates " +
    "to the other members with a notice of its own. A `created` notice whose `after.movedFrom` " +
    "names a trip (the caller's own entry was joined and moved in from it) is undone by moving " +
    "the entry back there and unlinking it, without a notice to the other members and without " +
    "sharing it into a group the previous trip belongs to.",
  tags,
  request: { params: idParam },
  responses: {
    200: ok("Undone", z.object({ undone: z.literal(true), entryId: z.string() })),
    404: err("`SHARE_NOTICE_NOT_FOUND`"),
    409: err(
      "`SHARE_UNDO_STALE` (the copy changed since; `fields` names what), " +
        "`SHARE_UNDO_UNAVAILABLE` or `SHARE_COPY_NOT_FOUND`"
    ),
  },
});

registry.registerPath({
  method: "post",
  path: "/sharing/notices/{id}/resolve",
  summary: "Answer a conflict with another server: take their value, or keep one's own",
  description:
    "A change from another server met a copy that had moved since, so nothing was written on " +
    "either side (spec 2026-10-20 F6). `theirs` writes the other value onto the caller's copy; " +
    "`mine` sends the caller's value again with the other one as its precondition. Either is an " +
    "ordinary change that propagates. Refused when the copy moved since the notice.",
  tags,
  request: { params: idParam, body: json(resolveConflictSchema) },
  responses: {
    200: ok("Answered", z.object({ resolved: z.literal(true), entryId: z.string() })),
    404: err("`SHARE_NOTICE_NOT_FOUND`"),
    409: err(
      "`SHARE_REMOTE_CONFLICT_STALE` (the copy changed since; `fields` names what), " +
        "`SHARE_UNDO_UNAVAILABLE` or `SHARE_COPY_NOT_FOUND`"
    ),
  },
});

registry.registerPath({
  method: "post",
  path: "/sharing/notices/{id}/duplicate",
  summary: "Answer a possible duplicate: link the copy with one's own entry, or keep both",
  description:
    "A `created` notice with `after.possibleDuplicate` ({entryId, tripId, tripName}) says a copy " +
    "was made although the caller holds the same entry on another trip of theirs. `link` makes " +
    "the caller's own row the keyed one, filed on the shared trip, and deletes the fresh copy; " +
    "the notice then carries `movedFrom`, so undo, leaving and deleting the trip send it back. " +
    "`keep` keeps both. Either sets `possibleDuplicate.resolved` (`linked` | `kept`).",
  tags,
  request: { params: idParam, body: json(resolveDuplicateSchema) },
  responses: {
    200: ok("Answered", z.object({ resolved: z.enum(["linked", "kept"]), entryId: z.string() })),
    404: err("`SHARE_NOTICE_NOT_FOUND`"),
    409: err(
      "`SHARE_UNDO_UNAVAILABLE` (no duplicate, or already answered), `SHARE_COPY_NOT_FOUND`, " +
        "`SHARE_TWIN_KEY_TAKEN` (a resync twin whose key another entry of the trip holds) or " +
        "`SHARE_TWIN_WAITING_FOR_PEER` (the caller's entry holds the smaller key; the other side links)"
    ),
  },
});

registry.registerPath({
  method: "post",
  path: "/sharing/notices/twins/link-identical",
  summary: "Merge every open twin notice whose two entries are identical",
  description:
    "Answers `link` on each open twin notice of the caller whose own entry and the incoming one " +
    "are the same (same place name on the same day), each through the single-notice answer. " +
    "`waitingForPeer` counts identical ones whose caller holds the smaller key (the other side " +
    "links); `skipped` those refused since the notice (changed, key taken).",
  tags,
  responses: {
    200: ok(
      "Counts",
      z.object({
        linked: z.number().int(),
        waitingForPeer: z.number().int(),
        skipped: z.number().int(),
      })
    ),
  },
});

registry.registerPath({
  method: "post",
  path: "/sharing/notices/{id}/delete-copy",
  summary: "After another member deleted an entry, delete the caller's own copy too",
  description:
    "Deletes only a row the share created in the caller's account. The caller's own entry that " +
    "only took the key (joined, linked, or moved in by a version before 2026-11-28) is never " +
    "deleted: it is unlinked and goes back to the trip it came from, answered as " +
    "`{deleted: false, kept: true, entryId, tripId}`.",
  tags,
  request: { params: idParam },
  responses: {
    200: ok(
      "Deleted, or kept as the caller's own entry",
      z.union([
        z.object({ deleted: z.literal(true) }),
        z.object({
          deleted: z.literal(false),
          kept: z.literal(true),
          entryId: z.string(),
          tripId: z.string().nullable(),
        }),
      ])
    ),
    404: err("`SHARE_NOTICE_NOT_FOUND`"),
    409: err("`SHARE_UNDO_UNAVAILABLE` or `SHARE_COPY_NOT_FOUND`"),
  },
});

registry.registerPath({
  method: "get",
  path: "/sharing/inbox/count",
  summary: "Open consent requests, unread sharing notices and open remote offers",
  tags,
  responses: {
    200: ok(
      "The inbox badge's share. `count` includes `remoteOffers` (the offers GET /sharing/remote/offers lists) and `connectionRequests` (requests to connect from people on other servers, plus pairings from before connections that wait to be confirmed; GET /sharing/connections lists them) and `planInvites` (invitations into a plan on another server; GET /remote-plans lists them with state `invited`). All three are 0 while cross-server trip sharing is off.",
      z.object({
        count: z.number().int(),
        remoteOffers: z.number().int(),
        connectionRequests: z.number().int(),
        planInvites: z.number().int(),
        pendingItems: z
          .number()
          .int()
          .describe("Open held-change items (GET /sharing/pending), one per trip and sender"),
        businessHolds: z
          .number()
          .int()
          .describe(
            "Trips with business visits waiting for the caller's release (GET /sharing/business-holds), one per trip; included in `count`"
          ),
      })
    ),
  },
});
