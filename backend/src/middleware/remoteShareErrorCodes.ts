/**
 * The error codes of trip sharing across servers (spec 2026-10-20 §7) —
 * `services/sharing/federation/`, raised through `remoteShareError()`. Part of `ApiErrorCode`
 * (`errorHandler.ts`), kept here so that list stays readable; the frontend maps each to DE/EN
 * copy (`components/sharing/remoteSharingCopy.ts`).
 */
export type RemoteShareApiErrorCode =
  | "SHARE_REMOTE_DISABLED"
  | "SHARE_REMOTE_INVITE_INVALID"
  | "SHARE_REMOTE_INVITE_WRONG_TAG"
  | "SHARE_REMOTE_INVITE_USED"
  | "SHARE_REMOTE_INVITE_EXPIRED"
  | "SHARE_REMOTE_INVITE_OWN_SERVER"
  | "SHARE_REMOTE_INVITE_LIMIT"
  | "SHARE_REMOTE_INVITE_NOT_FOUND"
  | "SHARE_REMOTE_DUPLICATE"
  /** `extra.origin` names the server the admin has not admitted. */
  | "SHARE_REMOTE_PEER_NOT_ADMITTED"
  | "SHARE_REMOTE_PEER_OUTDATED"
  | "SHARE_REMOTE_PEER_DISABLED"
  | "SHARE_REMOTE_UNREACHABLE"
  /** Offering a trip across servers (F-S4c); `_REFUSED` carries the other side's `extra.reason`. */
  | "SHARE_REMOTE_CONSENT_MISSING"
  | "SHARE_REMOTE_NOT_HOME"
  | "SHARE_REMOTE_ALREADY_MEMBER"
  | "SHARE_REMOTE_TRIP_TOO_LARGE"
  | "SHARE_REMOTE_PERSON_NOT_FOUND"
  | "SHARE_REMOTE_OFFER_NOT_FOUND"
  | "SHARE_OFFER_HAS_LIKELY_COPY"
  | "SHARE_REMOTE_REFUSED"
  | "SHARE_REMOTE_CONFLICT_STALE"
  /**
   * Linking an offer with an existing trip (forgejo#440): no such own trip; the trip is already in
   * a share group; the offered entries do not fit one preview.
   */
  | "SHARE_REMOTE_TRIP_NOT_FOUND"
  | "SHARE_REMOTE_LINK_TRIP_SHARED"
  | "SHARE_REMOTE_LINK_TOO_LARGE"
  /**
   * The lifecycle (F-S4e): nothing of the caller's on that trip waits for a confirmation; the
   * caller is not (or no longer) a member through any pairing; the trip's home is this server, so
   * it is offered from here, not asked for; no such person on the trip's roster.
   */
  | "SHARE_REMOTE_NOTHING_TO_CONFIRM"
  | "SHARE_REMOTE_NOT_MEMBER"
  | "SHARE_REMOTE_IS_HOME"
  | "SHARE_REMOTE_ROSTER_NOT_FOUND"
  /**
   * The simplified setup (2026-11-02, forgejo#301). `_PERSON_UNKNOWN`: the other server has no
   * findable user of that name — nothing says whether the name exists or the person opted out;
   * `_LOOKUP_LIMITED`: that server's lookup budget for this one is spent; `_STATS_NOT_SHARED`: the
   * person shows no statistics (at this level) to the caller; `_LEADERBOARD_UNAVAILABLE`: the
   * pairing was made with an invitation code and has no leaderboard pairing.
   */
  | "SHARE_REMOTE_PERSON_UNKNOWN"
  | "SHARE_REMOTE_LOOKUP_LIMITED"
  | "SHARE_REMOTE_STATS_NOT_SHARED"
  /** The person shows no achievements to the caller (switch off, or not an active connection). */
  | "SHARE_REMOTE_ACHIEVEMENTS_NOT_SHARED"
  | "SHARE_REMOTE_LEADERBOARD_UNAVAILABLE"
  /**
   * User connections (2026-11-02): a connection with that person exists already / is not in a
   * state the action needs / is required for what was asked (offering, reading) and is not active.
   */
  | "SHARE_REMOTE_CONNECTION_EXISTS"
  | "SHARE_REMOTE_CONNECTION_STATE"
  | "SHARE_REMOTE_CONNECTION_REQUIRED"
  | "SHARE_REMOTE_SERVER_NOT_CONNECTED"
  /** A bulk offer named a trip the bulk list would not offer to that person. */
  | "SHARE_REMOTE_BULK_NOT_CANDIDATE";
