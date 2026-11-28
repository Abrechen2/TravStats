/**
 * `/api/v1/sharing/remote/*` — the user's side of trip sharing across servers (spec 2026-10-20,
 * phase F-S4b): request bodies and the response shapes the OpenAPI spec publishes.
 */
import { z } from "./zod";
import { CONSENT_STATUSES } from "./sharing";
import { origin as peerOrigin } from "../services/federation/envelope";
import { SHARE_ENTITIES, SHARE_TYPES } from "../services/sharing/shareTypes";

const instant = z.iso.datetime();

/** The pasted code, as the user pasted it; `parseTripInviteCode` decides what it is. */
export const remoteClaimBodySchema = z.strictObject({ code: z.string().trim().min(1).max(400) });
export const remoteInviteIdSchema = z.string().uuid();

export const remoteStatusSchema = z.strictObject({
  available: z.boolean(),
  /** Why not, when not: the beta switch, the admin's switch, or no server identity. */
  reason: z.enum(["beta-off", "switch-off", "no-identity"]).nullable(),
  /** This server's origin while available — the part before `#` in the codes it issues. */
  origin: z.string().nullable(),
  /**
   * At least one peer is admitted: enabled, and a ping reached it (spec §10). Without one a code
   * can be issued but nobody can redeem it, so "Teilen" says so instead of offering nothing.
   */
  peerAdmitted: z.boolean(),
});
export const remoteInviteSchema = z.strictObject({
  id: z.string().uuid(),
  createdAt: instant,
  expiresAt: instant,
  tripId: z.string().uuid().nullable().describe("The trip a trip page's invitation offers"),
});
export const createdRemoteInviteSchema = remoteInviteSchema.extend({
  code: z.string().describe("`<origin>#trip:<64 hex>` — shown once; only its hash is stored"),
});
export const remotePersonSchema = z.strictObject({
  id: z.string().uuid(),
  origin: z.string().describe("The server this person's account is on"),
  username: z.string(),
  displayName: z.string(),
  consent: z.enum(CONSENT_STATUSES),
  statsLevel: z
    .enum(["off", "overview", "full"])
    .describe("What the caller lets this person see of their statistics (default off)"),
  leaderboard: z
    .enum(["unavailable", "off", "on"])
    .describe(
      "The caller's leaderboard switch for this person; `unavailable` for a pairing made with an invitation code"
    ),
  createdAt: instant,
  leaderboardIssue: z
    .literal("channel-mismatch")
    .optional()
    .describe(
      "Only on the answer of `people/find`: the two servers name the leaderboard pairing differently, so it was left unlinked (`leaderboard: unavailable`)"
    ),
});

/**
 * The answer to redeeming a code: the person, and `alreadyConnected` when the code was redeemed by
 * this account before and the pairing already existed (a retry the issuer answered "used").
 */
export const remoteClaimResultSchema = remotePersonSchema.extend({
  alreadyConnected: z.literal(true).optional(),
});

/**
 * A remote member's state (spec 2026-10-20 F3; `declined` added in F-S4c, so an offer the person
 * turned down reads as such instead of as a member who left). Also the CHECK
 * `trip_share_remote_members_state_check`; `shareVocabulary.test.ts` holds the two together.
 */
export const REMOTE_MEMBER_STATES = [
  "invited",
  "active",
  "declined",
  "unreachable",
  "suspended",
  "left",
  "revoked",
] as const;
export const remoteMemberStateSchema = z.enum(REMOTE_MEMBER_STATES);
export type RemoteMemberState = z.infer<typeof remoteMemberStateSchema>;

/**
 * A member's answer to a person on another server who is on the trip with them but is not their
 * own pairing (F-S4e roster): no row = not asked yet. Also the CHECK
 * `trip_share_roster_consents_status_check`; `shareVocabulary.test.ts` holds the two together.
 */
export const ROSTER_CONSENT_STATUSES = ["accepted", "declined"] as const;
export type RosterConsentStatus = (typeof ROSTER_CONSENT_STATUSES)[number];

/** F-S4c: offering a trip from its page, and answering an offer. */
export const remoteTripIdSchema = z.string().uuid();
export const remoteOfferIdSchema = z.string().uuid();
/**
 * A paired person (`remoteId`), or — since the simplified setup (2026-11-02) — a findable person
 * on a connected server, named by server and username: the pairing is made on the way.
 */
export const remoteOfferBodySchema = z.union([
  z.strictObject({ remoteId: z.string().uuid() }),
  z.strictObject({
    origin: peerOrigin,
    username: z.string().trim().min(1).max(80),
  }),
]);

/** Simplified setup (2026-11-02, forgejo#301): being found by people on connected servers. */
export const remoteFindableSchema = z.strictObject({
  findable: z.boolean().describe("Whether users of connected servers can find the caller"),
});
export const remoteServerSchema = z.strictObject({
  origin: z.string().describe("An admitted, verified server"),
});
export const remoteStatsLevelBodySchema = z.strictObject({
  level: z.enum(["off", "overview", "full"]),
});
export const remoteLeaderboardBodySchema = z.strictObject({ on: z.boolean() });
export const remoteStatsQuerySchema = z.strictObject({
  year: z.coerce.number().int().min(1900).max(2200).optional(),
});
export const remoteEntriesQuerySchema = z.strictObject({
  entity: z.enum(SHARE_ENTITIES.filter((e) => e !== "stop") as [string, ...string[]]),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
export const remoteOverviewSchema = z.strictObject({
  level: z.enum(["overview", "full"]).describe("The level the other person shows the caller"),
  snapshot: z
    .record(z.string(), z.unknown())
    .describe("The leaderboard's totals shape (`schemas/comparison.ts`), every group"),
});
export const remoteEntriesPageSchema = z.strictObject({
  entity: z.string(),
  total: z.number().int(),
  offset: z.number().int(),
  entries: z.array(
    z.strictObject({
      entity: z.string(),
      shareKey: z.string().describe("Random per read; not an identifier"),
      facts: z
        .record(z.string(), z.unknown())
        .describe("Fact lists only — never notes, costs or documents"),
    })
  ),
});

export const remoteMemberSchema = z.strictObject({
  id: z.string().uuid(),
  remoteId: z.string().uuid(),
  displayName: z.string(),
  username: z.string(),
  origin: z.string(),
  state: remoteMemberStateSchema,
  stateReason: z
    .string()
    .nullable()
    .describe(
      "Why the state is what it is (`off`, `peer-blocked`, `unreachable`, `restore`, `entries-too-large`, `entries-unattributed`); null when fine"
    ),
  stateSince: instant,
  delivery: z
    .strictObject({
      state: z.enum(["delivered", "pending", "retrying", "unreachable", "rejected", "paused"]),
      stateSince: instant
        .nullable()
        .describe("`retrying`/`unreachable`: failing since; `rejected`: when it was refused"),
      reason: z
        .string()
        .nullable()
        .describe(
          "`retrying`: the failure kind (`unreachable`, `remote-refused`, …; `local-error` for an error of this server, `remote-error` for one the other server met applying it); `rejected`: `schema`, `not-member`, `consent` or `too-large`"
        ),
      field: z.string().nullable().describe("`rejected` for `schema`: what did not parse"),
      label: z.string().nullable().describe("`rejected`: the entry the message was about"),
    })
    .describe("Where the changes made here stand on their way to this person (F-S4d)"),
});
const companionRefSchema = z.strictObject({ id: z.string().uuid(), name: z.string() });
/** A member as the trip page lists it: the caller's companion that IS them, or same-name candidates. */
export const tripRemoteMemberSchema = remoteMemberSchema.extend({
  companion: companionRefSchema
    .nullable()
    .describe("The caller's companion linked to this person — listed once, as that companion"),
  nameMatches: z
    .array(companionRefSchema.extend({ onTrip: z.boolean() }))
    .describe(
      "With no linked companion: the caller's unlinked companions whose name may be this person's, for the question \"Is this <name>?\" — never linked on the name alone"
    ),
});
export const offerablePersonSchema = z.strictObject({
  remoteId: z.string().uuid(),
  displayName: z.string(),
  username: z.string(),
  origin: z.string(),
});
export const rosterPersonSchema = z.strictObject({
  ref: z.string().uuid().describe("The person's id in this trip's roster — never an account id"),
  displayName: z.string(),
  origin: z.string(),
  relation: z
    .enum(["you", "paired", "here", "pending", ...ROSTER_CONSENT_STATUSES])
    .describe(
      "`paired`/`accepted`: their changes reach the caller's copy; `pending`/`declined`: they do not; `you`/`here`: the caller, or someone on this server (no answer needed)"
    ),
});
export const tripRemoteSharingSchema = z.strictObject({
  homeOrigin: z
    .string()
    .nullable()
    .describe("The server this trip came from; null when this server is its home"),
  members: z.array(tripRemoteMemberSchema),
  roster: z
    .array(rosterPersonSchema)
    .describe("Everyone on the trip on other servers, with whether their changes reach the caller"),
  reconfirmable: z
    .boolean()
    .describe(
      "A membership of the caller's waits for their confirmation (after a restore, a blocked server or a new key)"
    ),
  offerable: z.array(offerablePersonSchema),
});

/** F-S4e: answering a person on the roster, asking the home to add someone, the ids in paths. */
export const rosterRefSchema = z.string().uuid();
export const remoteMemberIdSchema = z.string().uuid();
export const rosterDecisionBodySchema = z.strictObject({
  decision: z.enum(ROSTER_CONSENT_STATUSES),
});
export const addRequestBodySchema = z.strictObject({
  displayName: z.string().trim().min(1).max(160),
  origin: peerOrigin
    .refine((v) => v !== "local", "not a server origin")
    .optional()
    .describe("The server of the person to add, when known (`https://host`)"),
  note: z.string().trim().max(500).optional(),
});
export const addRequestedSchema = z.strictObject({
  requested: z.literal(true),
  origin: z.string().describe("The trip's home server, which was asked"),
});
const counts = z.strictObject(
  Object.fromEntries(SHARE_ENTITIES.map((e) => [SHARE_TYPES[e].countKey, z.number().int()]))
);
export const receivedOfferSchema = z.strictObject({
  id: z.string().uuid(),
  from: z.strictObject({ displayName: z.string(), username: z.string(), origin: z.string() }),
  trip: z.strictObject({
    name: z.string(),
    startDay: z.string().nullable(),
    endDay: z.string().nullable(),
  }),
  roster: z.array(z.strictObject({ displayName: z.string(), origin: z.string() })),
  counts,
  offeredAt: instant,
});
/** `createNew`: the person saw the likely-copy hint and wants a new trip anyway. */
export const acceptOfferBodySchema = z.strictObject({ createNew: z.boolean().optional() });

export const acceptedOfferSchema = z.strictObject({ tripId: z.string().uuid() });
