/**
 * The trip-share wire contract (spec 2026-10-20 §4), served at `POST /api/v1/trip-share-peer`.
 * A protocol of its own beside the comparison protocol: its own route, its own schemas, the
 * shared crypto only. Nothing here imports the comparison contract, and
 * `services/sharing/federation/__tests__/separation.test.ts` fails if anything ever does.
 *
 * Phases built: F-S4a (`ping`), F-S4b (`invite-claim` / `invite-claim-reply`), F-S4c (`offer`,
 * `offer-answer`, `entries`), F-S4d (`fact-update`, `entry-create`, `entry-removed`), F-S4e
 * (`roster`, `leave`, `revoke`, `add-request`) and the catch-up of 2026-10-21 (`resync`,
 * `entries-up`, `nudge`, named in the ping's `features`), each group message answered by an `ack`. Messages are strict objects
 * discriminated on `kind`; every one carries a `messageId` and a `sentAt` instant (ADR 0002: a `Z`
 * instant, never an offset-less datetime). A group message also carries `groupRef` (the group's
 * `federatedRef`) and `seq`, one sequence per (sending origin, group): the receiver accepts only
 * the next one (`streams.ts`).
 *
 * An entry carries the fact lists only (`services/sharing/federation/wire/shapes.ts`); there is
 * no private half on this wire at all (owner decision O1, 2026-10-20).
 */
import { z } from "./zod";
import { connectionSwitchesSchema, type ConnectionSwitches } from "./connectionSwitches";
import { PLAN_PACKETS } from "./tripSharePlans";
import { RESYNC_PACKETS } from "./tripSharePeerResync";
import { origin as peerOrigin } from "../services/federation/envelope";
import { SHARE_ENTITIES, SHARE_TYPES } from "../services/sharing/shareTypes";
import {
  ENTRY_SHAPES,
  wireEntrySchema,
  wireTripSchema,
} from "../services/sharing/federation/wire/shapes";

/** The envelope purpose this protocol signs and accepts (envelope version 2). */
export const TRIP_SHARE_PURPOSE = "trip-share/1" as const;
/** Trip-share protocol versions this server serves; the ping answers with them. */
export const TRIP_SHARE_VERSIONS = [1] as const;
/**
 * Messages added to version 1 after rc.18, named in the ping answer (Q4–Q6, 2026-10-21). A peer from
 * before them answers an unknown kind with the uniform 403, so a sender asks first (`peerFeatures.ts`).
 */
export const TRIP_SHARE_FEATURES = [
  "resync",
  "entries-up",
  "nudge",
  // Simplified setup (2026-11-02, forgejo#301): find a person on a connected server, read their shown stats.
  "directory",
  "stats",
  // User connections (2026-11-02): connect-request / -accept / -decline / -revoke / -settings.
  "connections",
  // Plans over a connection (2026-11-02 §4): plan-invite / -join / -decline / -leave and the proxied calls.
  "plans",
  // Achievements over a connection (2026-11-03): achievements-read, gated by the `achievements` switch.
  "achievements",
  // Hand-drawn cruise lines as a cruise fact (2026-11-24): `legRoutes` in entries and changes.
  "leg-routes",
  // Linking an existing copy (forgejo#440): `offer-preview`, the offered entries before the answer.
  "offer-preview",
  // A ferry's `manualScope` as a fact (rc.46): whether a hand-drawn line is the pair's or the crossing's.
  "ferry-manual-scope",
  // A paged `offer-preview` (2026-11-28): one `entries`-sized page each, so long lines can be compared.
  "offer-preview-paged",
  "offer-preview-lines-omitted", // rc.52: an entry larger than a page travels without its lines
  "share-resync", // rc.52: `share-keys`, `share-resend`, `resend` on an entry-create
  "entry-notes", // rc.53: an entry's `notes` as a shared fact
  "place-visits", // rc.53: `placeVisit` entries
  "share-documents", // rc.53: `document` entries and `share-doc-get`
] as const;
export type TripShareFeature = (typeof TRIP_SHARE_FEATURES)[number];

const uuid = z.string().uuid();
/** A UTC instant with `Z`; an offset-less or offset datetime is refused (ADR 0002 D3). */
const instant = z.iso.datetime();
const header = { messageId: uuid, sentAt: instant };
export const inviteSecretSchema = z.string().regex(/^[a-f0-9]{64}$/);
const username = z.string().trim().min(1).max(80);
const displayName = z.string().trim().min(1).max(160);

export const tripPingSchema = z.strictObject({ kind: z.literal("ping"), ...header });

/**
 * The claimant's server redeems a code against the inviting server. `channel` is random
 * entropy the claimant's server minted for its user in this pairing — never an account id.
 * The names are that server's word, under its signature.
 */
export const inviteClaimSchema = z.strictObject({
  kind: z.literal("invite-claim"),
  ...header,
  code: inviteSecretSchema,
  channel: uuid,
  username,
  displayName,
});

/**
 * Server-level trust (owner direction 2026-10-26, forgejo#301): a user of one admitted server
 * looks up a user of the other, who opted in to being found. `username` is the person asked for,
 * `channel` the asker's server's name for its user in the pairing, `leaderboardChannel` the one
 * both servers will use for the leaderboard pairing made together with it. The names are that
 * server's word, under its signature. The answer never says why it is `paired: false` (no such
 * user, not findable, consent withdrawn, pairing limit): nothing to enumerate users with.
 */
export const directoryPairSchema = z.strictObject({
  kind: z.literal("directory-pair"),
  ...header,
  username,
  channel: uuid,
  leaderboardChannel: uuid,
  fromUsername: username,
  fromDisplayName: displayName,
});

export const directoryPairReplySchema = z.discriminatedUnion("paired", [
  z.strictObject({
    kind: z.literal("directory-pair-reply"),
    paired: z.literal(true),
    /** The answering server's name for its user in this pairing. */
    channel: uuid,
    /** The channel the asker must hold for its own user (equals the proposed one unless a pairing existed). */
    adoptChannel: uuid,
    leaderboardChannel: uuid,
    username,
    displayName,
  }),
  z.strictObject({
    kind: z.literal("directory-pair-reply"),
    paired: z.literal(false),
    /** True when this server's per-peer lookup budget is spent: the asker may try later. */
    limited: z.boolean().optional(),
  }),
]);

/** What a person lets a paired person see of their statistics (CHECK remote_share_accounts_stats_level_check). */
export { STATS_LEVELS, type StatsLevel } from "./connectionSwitches";

/**
 * A viewer's server reads the statistics a person on this server chose to show it. `from` is the
 * viewer's pairing channel (as in an offer), `to` the one of the person asked. `overview` needs
 * level overview or full; `entries` needs full and pages through one entry type.
 */
export const statsReadSchema = z.strictObject({
  kind: z.literal("stats-read"),
  ...header,
  from: uuid,
  to: uuid,
  part: z.enum(["overview", "entries"]),
  year: z.number().int().min(1900).max(2200).nullable(),
  entity: z.enum(SHARE_ENTITIES).optional(),
  offset: z.number().int().min(0).max(1_000_000).optional(),
});

export const STATS_PAGE_SIZE = 25;

/**
 * Refusals read alike for every cause (unknown pairing, level too low, person gone): the
 * viewer's screen says "not shared", and nothing tells a stranger which pairings exist.
 */
export const statsReplySchema = z.union([
  z.strictObject({ kind: z.literal("stats-reply"), status: z.literal("notShared") }),
  z.strictObject({
    kind: z.literal("stats-reply"),
    status: z.literal("ok"),
    level: z.enum(["overview", "full"]),
    part: z.literal("overview"),
    /** The leaderboard's totals shape, every group the person has visible; reused, not invented. */
    snapshot: z.json(),
  }),
  z.strictObject({
    kind: z.literal("stats-reply"),
    status: z.literal("ok"),
    level: z.literal("full"),
    part: z.literal("entries"),
    entity: z.enum(SHARE_ENTITIES),
    total: z.number().int().min(0),
    offset: z.number().int().min(0),
    entries: z.array(wireEntrySchema).max(STATS_PAGE_SIZE),
  }),
]);
/**
 * A connected person's server reads the achievements this person chose to show it (the
 * `achievements` switch of the connection, spec 2026-11-02 §2): the badges earned and the totals,
 * never a record. `from` is the asker's channel for the person, `to` the one of the person asked.
 */
export const achievementsReadSchema = z.strictObject({
  kind: z.literal("achievements-read"),
  ...header,
  from: uuid,
  to: uuid,
});

/** More than the catalogue ever holds; a bound for the reply, not a page size. */
export const MAX_REMOTE_BADGES = 1000;

export const remoteBadgeSchema = z.strictObject({
  code: z.string().max(80),
  name: z.string().max(200),
  description: z.string().max(500),
  category: z.string().max(40),
  domain: z.string().max(40),
  tier: z.string().max(20),
  icon: z.string().max(80),
  points: z.number().int().min(0),
  /** First time the requirement was met; null for a badge held without a recorded date. */
  unlockedAt: instant.nullable(),
});

/** Refusals read alike for every cause, as for statistics: nothing tells a stranger what exists. */
export const achievementsReplySchema = z.union([
  z.strictObject({ kind: z.literal("achievements-reply"), status: z.literal("notShared") }),
  z.strictObject({
    kind: z.literal("achievements-reply"),
    status: z.literal("ok"),
    summary: z.strictObject({
      totalAchievements: z.number().int().min(0),
      unlockedAchievements: z.number().int().min(0),
      totalPoints: z.number().int().min(0),
      rank: z.string().max(40),
    }),
    earned: z.array(remoteBadgeSchema).max(MAX_REMOTE_BADGES),
  }),
]);
export type AchievementsRead = z.infer<typeof achievementsReadSchema>;
export type AchievementsReply = z.infer<typeof achievementsReplySchema>;
export type RemoteBadge = z.infer<typeof remoteBadgeSchema>;

/**
 * User connections (spec 2026-11-02 §3), the second layer above the admins' key exchange: one
 * person asks another to connect, each side states what *it* gives (`switches`, directional), and
 * the other confirms. `generation` is the sender's own counter; the receiver takes a message only
 * when it is newer than the last it accepted from that side, so a repeat or an overtaken message
 * changes nothing. Every connection message is answered `{received:true}` whatever happened — the
 * answer is no oracle for who exists, is findable or has blocked whom.
 */
export { connectionSwitchesSchema, type ConnectionSwitches };
const generation = z.number().int().positive().max(2_147_483_647);

/**
 * `channel` is the name the asker's server mints for its user in this connection (never an account
 * id); a pairing that existed before names its known channel. `leaderboardChannel` is the one both
 * servers will use should the leaderboard switch be on.
 */
export const connectRequestSchema = z.strictObject({
  kind: z.literal("connect-request"),
  ...header,
  channel: uuid,
  leaderboardChannel: uuid,
  generation,
  toUsername: username,
  fromUsername: username,
  fromDisplayName: displayName,
  switches: connectionSwitchesSchema,
});
/** `from` is the accepting side's own channel (minted there), `to` the asker's `channel`. */
export const connectAcceptSchema = z.strictObject({
  kind: z.literal("connect-accept"),
  ...header,
  from: uuid,
  to: uuid,
  generation,
  username,
  displayName,
  leaderboardChannel: uuid,
  switches: connectionSwitchesSchema,
});
export const connectDeclineSchema = z.strictObject({
  kind: z.literal("connect-decline"),
  ...header,
  from: uuid,
  to: uuid,
  generation,
});
export const connectRevokeSchema = z.strictObject({
  kind: z.literal("connect-revoke"),
  ...header,
  from: uuid,
  to: uuid,
  generation,
});
export const connectSettingsSchema = z.strictObject({
  kind: z.literal("connect-settings"),
  ...header,
  from: uuid,
  to: uuid,
  generation,
  switches: connectionSwitchesSchema,
});
export const connectReplySchema = z.strictObject({ received: z.literal(true) });
export type ConnectRequest = z.infer<typeof connectRequestSchema>;
export type ConnectAccept = z.infer<typeof connectAcceptSchema>;
export type ConnectDecline = z.infer<typeof connectDeclineSchema>;
export type ConnectRevoke = z.infer<typeof connectRevokeSchema>;
export type ConnectSettings = z.infer<typeof connectSettingsSchema>;

export type DirectoryPair = z.infer<typeof directoryPairSchema>;
export type DirectoryPairReply = z.infer<typeof directoryPairReplySchema>;
export type StatsRead = z.infer<typeof statsReadSchema>;
export type StatsReply = z.infer<typeof statsReplySchema>;

/** Most entries an `entries` message may carry, and a trip may hold to be offered (spec §4). */
export const MAX_ENTRIES_PER_MESSAGE = 50;
export const MAX_ENTRIES_PER_TRIP = 500;

const seq = z.number().int().positive().max(2_147_483_647);
const groupHeader = { ...header, groupRef: uuid, seq };

/**
 * Who is on the trip, as the home server names them (F5): needed for consent, nothing more. `ref`
 * is the person's id in this group's roster, minted by the home (F-S4e) — random per group, never
 * an account id — so a member can say yes to one person and a change can name its author.
 */
export const rosterEntrySchema = z.strictObject({
  ref: uuid,
  displayName,
  origin: z.string().max(300),
});
/** Most people a roster names. */
export const MAX_ROSTER = 100;
/** How many entries of each type; `placeVisits`/`documents` are optional (a server before rc.53 sends none). */
const count = () => z.number().int().min(0).max(MAX_ENTRIES_PER_TRIP);
export const offerCountsSchema = z.strictObject({
  ...Object.fromEntries(SHARE_ENTITIES.map((e) => [SHARE_TYPES[e].countKey, count()])),
  placeVisits: count().optional(),
  documents: count().optional(),
});

/**
 * The home server offers a trip to one person there (`to`, the channel that server minted for
 * them; `from`, the one minted here for the offering member). Trip facts, roster, counts — no
 * entries yet: a declined or unanswered offer copies nothing.
 */
export const offerSchema = z.strictObject({
  kind: z.literal("offer"),
  ...groupHeader,
  from: uuid,
  to: uuid,
  /** The roster refs of the offering member (`from`) and of the person offered to (`to`). */
  self: uuid,
  you: uuid,
  trip: wireTripSchema,
  roster: z.array(rosterEntrySchema).max(MAX_ROSTER),
  counts: offerCountsSchema,
});

/**
 * Linking an existing copy (forgejo#440): before answering an offer, the person's server asks the
 * home for the offered entries, so the person can compare them with a trip they already hold.
 * Not a group message (no seq): a read, answered only for an offer still waiting for that pairing.
 */
/** Most pages an offer preview may take: the bounded memory budget of a dry run (~32 MB). */
export const MAX_OFFER_PREVIEW_PAGES = 32;

export const offerPreviewSchema = z.strictObject({
  kind: z.literal("offer-preview"),
  ...header,
  groupRef: uuid,
  /** The asking person's channel (minted by their server), then the offering member's. */
  from: uuid,
  to: uuid,
  /**
   * The page asked for (`offer-preview-paged`); absent from a server before it, which gets every
   * entry in one reply as before.
   */
  page: z
    .number()
    .int()
    .min(0)
    .max(MAX_OFFER_PREVIEW_PAGES - 1)
    .optional(),
  /** An entry larger than a page may come without its lines (`offer-preview-lines-omitted`). */
  omitLines: z.literal(true).optional(),
});

export const offerPreviewReplySchema = z.union([
  z.strictObject({ kind: z.literal("offer-preview-reply"), status: z.literal("notOffered") }),
  z.strictObject({ kind: z.literal("offer-preview-reply"), status: z.literal("tooLarge") }),
  z.strictObject({
    kind: z.literal("offer-preview-reply"),
    status: z.literal("ok"),
    entries: z.array(wireEntrySchema).max(MAX_ENTRIES_PER_TRIP),
    /** A paged reply: the next page, null on the last. Absent from an unpaged reply. */
    next: z
      .number()
      .int()
      .min(1)
      .max(MAX_OFFER_PREVIEW_PAGES - 1)
      .nullable()
      .optional(),
    /** A paged reply: how many entries all pages carry together, to check the pages add up. */
    total: z.number().int().min(0).max(MAX_ENTRIES_PER_TRIP).optional(),
    /** A paged reply: a digest of every entry of the trip, the same on all pages of one read. */
    revision: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    /** The entries of this page sent without their lines (asked with `omitLines`). */
    linesOmitted: z
      .array(z.strictObject({ entity: z.enum(SHARE_ENTITIES), shareKey: uuid }))
      .max(MAX_ENTRIES_PER_TRIP)
      .optional(),
  }),
]);

/** The person's own answer on their own server — consent on the receiving side. */
export const offerAnswerSchema = z.strictObject({
  kind: z.literal("offer-answer"),
  ...groupHeader,
  /** The answering person's channel (minted by their server), then the offering member's. */
  from: uuid,
  to: uuid,
  answer: z.enum(["accept", "decline"]),
});

/**
 * Entries of the offering member's trip (`from`), at most fifty per message, each named with the
 * roster ref of who brought it into the group (`authors`, F-S4e): the receiver copies an entry
 * only for a person paired with or agreeing to its author, and one named by nobody not at all.
 */
export const entriesSchema = z.strictObject({
  kind: z.literal("entries"),
  ...groupHeader,
  from: uuid,
  entries: z.array(wireEntrySchema).min(1).max(MAX_ENTRIES_PER_MESSAGE),
  authors: z.array(z.strictObject({ shareKey: uuid, ref: uuid })).max(MAX_ENTRIES_PER_MESSAGE),
  /**
   * The answer to a `resync` (Q4): the home's current state. The spoke then also compares the
   * entries it holds (`resyncApply.ts`) instead of keeping only the ones it lacks. Sent only to a
   * server that asked, so never to one that would refuse the field.
   */
  resync: z.literal(true).optional(),
});

/**
 * A spoke asks the home for the trip's current state (Q4, Q5): after its person said yes to
 * someone on the roster, or confirmed the trip again after a restore. `accepted` are the roster
 * refs the person said yes to; the home sends only entries brought in by them, by the home member
 * of the pairing or by the person themselves. The spoke gates every entry again on arrival.
 */
export const resyncSchema = z.strictObject({
  kind: z.literal("resync"),
  ...groupHeader,
  from: uuid,
  to: uuid,
  accepted: z.array(uuid).max(MAX_ROSTER),
});

/**
 * A restored spoke sends up the entries its own person brought into the trip (Q5). The home takes
 * each like an `entry-create` from that pairing, and only if it never knew it.
 */
export const entriesUpSchema = z.strictObject({
  kind: z.literal("entries-up"),
  ...groupHeader,
  from: uuid,
  to: uuid,
  entries: z.array(wireEntrySchema).min(1).max(MAX_ENTRIES_PER_MESSAGE),
});

/**
 * "Deliver now" (Q6): the sender's person just confirmed a membership again; the receiver retries
 * its waiting messages for that pairing at once instead of at the backoff. A control message (no
 * group, no seq): it changes no state the sender could rely on, and is rate-limited per server.
 */
export const nudgeSchema = z.strictObject({
  kind: z.literal("nudge"),
  ...header,
  from: uuid,
  to: uuid,
});
/** Whether the nudge was honoured (false: unknown pairing, or too soon after the last one). */
export const nudgeReplySchema = z.strictObject({ nudged: z.boolean() });

/**
 * Who made a change (F-S4d), as the sending server CLAIMS it. `origin` is absent when the change
 * was made on the sending server itself; a home relaying a spoke's change names the spoke. The
 * receiver honours the claim only from the group's home and only for an origin it knows as a
 * member of the group (`inbound.ts` `authorOf`); otherwise the author is the sending pairing.
 */
export const changeActorSchema = z.strictObject({
  displayName,
  // The canonical form only (`https://host`, no path, port or trailing slash): a claim is
  // compared with stored origins byte for byte, so a variant spelling is refused, not matched.
  origin: peerOrigin.refine((v) => v !== "local", "not a server origin").optional(),
  /**
   * The author's roster ref (F-S4e), set by the home: a spoke names a relayed author by its
   * roster, never by the claimed name, and applies the change only for a member who said yes to
   * that person. A ref the spoke does not know is not applied.
   */
  ref: uuid.optional(),
});

/**
 * The propagation messages (F-S4d) are between two pairings: `from` is the channel the receiving
 * server minted for the sending side's member, `to` the one minted for its own person — the same
 * two names as `offer`.
 */
const pairingHeader = { ...groupHeader, from: uuid, to: uuid, actor: changeActorSchema };
const entity = z.enum(SHARE_ENTITIES);

/** Most facts one `fact-update` may change. */
export const MAX_CHANGES_PER_UPDATE = 100;

/**
 * One fact of one entry changed (F6): per fact the value the sender held BEFORE and the one it
 * holds now, each in the field's wire form (`ENTRY_SHAPES[entity][field]`). The receiver writes
 * a fact only where its copy still holds `before`; a reference is compared by its natural key
 * (UN/LOCODE, IMO, …), never by either server's catalogue id.
 */
export const factUpdateSchema = z
  .strictObject({
    kind: z.literal("fact-update"),
    ...pairingHeader,
    entity,
    shareKey: uuid,
    changes: z
      .array(z.strictObject({ field: z.string().max(80), before: z.json(), after: z.json() }))
      .min(1)
      .max(MAX_CHANGES_PER_UPDATE),
  })
  .superRefine((message, ctx) => {
    const shape = ENTRY_SHAPES[message.entity];
    message.changes.forEach((change, i) => {
      const codec = Object.hasOwn(shape, change.field) ? shape[change.field] : undefined;
      if (!codec) {
        ctx.addIssue({ code: "custom", path: ["changes", i, "field"], message: "unknown fact" });
        return;
      }
      for (const side of ["before", "after"] as const) {
        if (!codec.wire.safeParse(change[side]).success)
          ctx.addIssue({ code: "custom", path: ["changes", i, side], message: "not this fact" });
      }
    });
  });

/** One entry added to the shared trip (or moved into it), exactly as in `entries`. */
export const entryCreateSchema = z.strictObject({
  kind: z.literal("entry-create"),
  ...pairingHeader,
  entry: wireEntrySchema,
  resend: z.literal(true).optional(), // rc.52 resync: a twin is proposed, not copied
});

/** An entry was deleted or moved out of the trip: a notice only, a copy is never removed. */
export const entryRemovedSchema = z.strictObject({
  kind: z.literal("entry-removed"),
  ...pairingHeader,
  entity,
  shareKey: uuid,
  reason: z.enum(["deleted", "movedOut"]),
});

/**
 * The roster (F-S4e), home → each spoke member, whenever someone joins or leaves: who is on the
 * trip, with `self` (the home member of this pairing) and `you` (the person it is sent to). The
 * stream's order makes the latest one true; a spoke keeps names of people who left.
 */
export const rosterSchema = z.strictObject({
  kind: z.literal("roster"),
  ...groupHeader,
  from: uuid,
  to: uuid,
  self: uuid,
  you: uuid,
  members: z.array(rosterEntrySchema).max(MAX_ROSTER),
});

/** A member left the trip (F-S4e); their copy stays theirs (decision 5). Either direction. */
export const leaveSchema = z.strictObject({
  kind: z.literal("leave"),
  ...groupHeader,
  from: uuid,
  to: uuid,
});

/**
 * The consent of this pairing was withdrawn (F-S4e): the sender has stopped at once, the
 * receiver stops too, and a copy on the spoke leaves its group. Sent once per group the pairing
 * shares; it ends the pairing's consent as a whole.
 */
export const revokeSchema = z.strictObject({
  kind: z.literal("revoke"),
  ...groupHeader,
  from: uuid,
  to: uuid,
});

/**
 * A spoke member asks the home to offer the trip to someone else (F5, F-S4e). A request only:
 * offers stay with the home, whose member decides — by the person named here, nothing more.
 */
export const addRequestSchema = z.strictObject({
  kind: z.literal("add-request"),
  ...groupHeader,
  from: uuid,
  to: uuid,
  person: z.strictObject({
    displayName,
    origin: peerOrigin.refine((v) => v !== "local", "not a server origin").optional(),
  }),
  note: z.string().trim().max(500).optional(),
});

export const tripSharePacket = z.discriminatedUnion("kind", [
  tripPingSchema,
  inviteClaimSchema,
  offerSchema,
  offerPreviewSchema,
  ...RESYNC_PACKETS,
  offerAnswerSchema,
  entriesSchema,
  factUpdateSchema,
  entryCreateSchema,
  entryRemovedSchema,
  rosterSchema,
  leaveSchema,
  revokeSchema,
  addRequestSchema,
  resyncSchema,
  entriesUpSchema,
  nudgeSchema,
  directoryPairSchema,
  statsReadSchema,
  achievementsReadSchema,
  connectRequestSchema,
  connectAcceptSchema,
  connectDeclineSchema,
  connectRevokeSchema,
  connectSettingsSchema,
  ...PLAN_PACKETS,
]);

/** The group messages; a header of one of these is answered `schema` when the body fails. */
export const GROUP_KINDS = [
  "offer",
  "offer-answer",
  "entries",
  "fact-update",
  "entry-create",
  "entry-removed",
  "roster",
  "leave",
  "revoke",
  "add-request",
  "resync",
  "entries-up",
] as const;

/**
 * The group messages that leave through the outbox (F-S4d); the offer and its answer, a
 * person's own click, are sent directly. Also the CHECK `trip_share_outbox_kind_check`;
 * `shareVocabulary.test.ts` holds the two together.
 */
export const OUTBOX_KINDS = [
  "entries",
  "fact-update",
  "entry-create",
  "entry-removed",
  // F-S4e: the roster, and the end of a membership — told even after the member stopped
  // receiving anything else.
  "roster",
  "leave",
  "revoke",
  // Q4/Q5 (2026-10-21): a spoke's request for the current state, and its own entries after a
  // restore — retried while the home does not answer, parked when it does not know them.
  "resync",
  "entries-up",
] as const satisfies readonly (typeof GROUP_KINDS)[number][];
export type OutboxKind = (typeof OUTBOX_KINDS)[number];

/** Read when a group message fails its schema, to answer `ack rejected: schema` instead of 403. */
export const groupHeaderSchema = z.object({
  kind: z.enum(GROUP_KINDS),
  messageId: uuid,
  groupRef: uuid,
  seq,
});

/** Every kind this server knows; anything else is a newer peer's message. */
const KNOWN_KINDS = new Set<string>(tripSharePacket.options.map((o) => o.shape.kind.value));

/** The header of a group message whose kind this server does not know at all. */
export const unknownGroupKindSchema = z.object({
  kind: z
    .string()
    .min(1)
    .max(40)
    .refine((k) => !KNOWN_KINDS.has(k)),
  messageId: uuid,
  groupRef: uuid,
  seq,
});

/**
 * The answer to a group message. `gap` names the seq the receiver expects next; `not-member`
 * means no group, member or pairing here matches; `consent` that the person's consent with the
 * sender is not accepted here; `schema` names the first field that did not parse; `error` that
 * the receiver failed to apply it for a reason of its own (its database, its code) — nothing was
 * written, and the sender retries it; `suspended` that the membership is held here (a restore,
 * a re-pinned key, a blocked server) until its person confirms it again — retried, not parked;
 * `unsupported` that this server does not know the message's kind (a newer peer's message) —
 * parked, never read as delivered.
 */
export const ACK_REJECTIONS = [
  "gap",
  "not-member",
  "consent",
  "schema",
  "error",
  "suspended",
  "unsupported",
] as const;
export type AckRejection = (typeof ACK_REJECTIONS)[number];
/**
 * A `fact-update` answered with the facts that were NOT written because the receiver's copy had
 * moved since (F6): per fact, the value it holds, in wire form — so the sender's person sees both
 * values too, and nothing was swapped on either side.
 */
export const ackConflictSchema = z.strictObject({ field: z.string().max(80), held: z.json() });
export const ackSchema = z.union([
  z.strictObject({
    kind: z.literal("ack"),
    received: seq,
    conflicts: z.array(ackConflictSchema).max(MAX_CHANGES_PER_UPDATE).optional(),
  }),
  z.strictObject({
    kind: z.literal("ack"),
    rejected: z.enum(ACK_REJECTIONS),
    expected: seq.optional(),
    field: z.string().max(200).optional(),
  }),
]);
export type TripShareAck = z.infer<typeof ackSchema>;
export type TripSharePacket = z.infer<typeof tripSharePacket>;

/** Not strict: a newer server may say more, and only `tripShare` is read. */
export const tripPingReplySchema = z.object({
  tripShare: z.array(z.number().int().positive()).max(8),
  /** Messages added after rc.18 (`TRIP_SHARE_FEATURES`); absent on a server from before them. */
  features: z.array(z.string().max(40)).max(32).optional(),
});

/**
 * Why a code was not redeemed. The secret is 256 bits, so naming "used" or "expired" for a code
 * the claimant holds tells nobody anything about other codes; it lets the claimant's screen say
 * which instead of one shrug. An inactive issuer reads as `unknown`.
 */
export const INVITE_REFUSALS = ["unknown", "used", "expired", "duplicate"] as const;
export type InviteRefusal = (typeof INVITE_REFUSALS)[number];

export const inviteClaimReplySchema = z.discriminatedUnion("accepted", [
  z.strictObject({
    kind: z.literal("invite-claim-reply"),
    accepted: z.literal(true),
    /** Random entropy the inviting server minted for its user in this pairing. */
    channel: uuid,
    username,
    displayName,
    /** The group a trip page's invitation is for (F-S4c); a person-level invitation sends null. */
    federatedRef: uuid.nullable(),
    /**
     * A trip page's invitation offers its trip at once, inside the reply: the claimant's server
     * records the pairing and the offer together, so no offer can arrive before the pairing it
     * is addressed to exists. Null for a person-level invitation.
     */
    offer: offerSchema.nullable().optional(),
  }),
  z.strictObject({
    kind: z.literal("invite-claim-reply"),
    accepted: z.literal(false),
    reason: z.enum(INVITE_REFUSALS),
  }),
]);

export type TripPing = z.infer<typeof tripPingSchema>;
export type InviteClaim = z.infer<typeof inviteClaimSchema>;
export type InviteClaimReply = z.infer<typeof inviteClaimReplySchema>;
export type TripOffer = z.infer<typeof offerSchema>;
export type OfferAnswer = z.infer<typeof offerAnswerSchema>;
export type OfferPreview = z.infer<typeof offerPreviewSchema>;
export type OfferPreviewReply = z.infer<typeof offerPreviewReplySchema>;
export type EntriesMessage = z.infer<typeof entriesSchema>;
export type FactUpdateMessage = z.infer<typeof factUpdateSchema>;
export type EntryCreateMessage = z.infer<typeof entryCreateSchema>;
export type EntryRemovedMessage = z.infer<typeof entryRemovedSchema>;
export type ChangeActor = z.infer<typeof changeActorSchema>;
export type AckConflict = z.infer<typeof ackConflictSchema>;
export type PropagationMessage = FactUpdateMessage | EntryCreateMessage | EntryRemovedMessage;
export type RosterMessage = z.infer<typeof rosterSchema>;
export type RosterEntry = z.infer<typeof rosterEntrySchema>;
export type LeaveMessage = z.infer<typeof leaveSchema>;
export type RevokeMessage = z.infer<typeof revokeSchema>;
export type AddRequestMessage = z.infer<typeof addRequestSchema>;
export type ResyncMessage = z.infer<typeof resyncSchema>;
export type EntriesUpMessage = z.infer<typeof entriesUpSchema>;
export type NudgeMessage = z.infer<typeof nudgeSchema>;
export type LifecycleMessage = RosterMessage | LeaveMessage | RevokeMessage | AddRequestMessage;
export type GroupMessage =
  | TripOffer
  | OfferAnswer
  | EntriesMessage
  | PropagationMessage
  | LifecycleMessage
  | ResyncMessage
  | EntriesUpMessage;
