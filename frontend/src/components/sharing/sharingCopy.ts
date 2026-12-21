import { saveErrorKey } from "../../lib/saveErrorMessage";
import type { TripPerson } from "../../types/sharing";

/**
 * The sentence a failed sharing action shows: the server's codes first, then
 * the shared save rules (network, rate limit, demo account), then the action's
 * own fallback. Never the server's English prose.
 */
export function sharingErrorKey(err: unknown, fallbackKey: string): string {
  return saveErrorKey(err, fallbackKey, {
    SHARE_USER_NOT_FOUND: "sharing:errors.userNotFound",
    SHARE_SELF: "sharing:errors.self",
    SHARE_CONSENT_DUPLICATE: "sharing:errors.duplicate",
    SHARE_CONSENT_NOT_FOUND: "sharing:errors.consentNotFound",
    SHARE_CONSENT_NOT_PENDING: "sharing:errors.notPending",
    SHARE_CONSENT_REQUIRED: "sharing:errors.consentRequired",
    SHARE_GROUP_CONSENT_REQUIRED: "sharing:errors.groupConsentRequired",
    SHARE_TRIP_IN_OTHER_GROUP: "sharing:errors.tripInOtherGroup",
    COMPANION_NOT_FOUND: "sharing:errors.companionNotFound",
    SHARE_COMPANION_ALREADY_LINKED: "sharing:errors.alreadyLinked",
    SHARE_COMPANION_NOT_LINKED: "sharing:errors.notLinked",
    SHARE_TRIP_NOT_SHARED: "sharing:errors.notShared",
    TRIP_NOT_FOUND: "sharing:errors.tripNotFound",
    SHARE_NOTICE_NOT_FOUND: "sharing:errors.noticeNotFound",
    SHARE_UNDO_STALE: "sharing:errors.undoStale",
    SHARE_UNDO_UNAVAILABLE: "sharing:errors.undoUnavailable",
    SHARE_COPY_NOT_FOUND: "sharing:errors.copyNotFound",
    SHARE_TWIN_WAITING_FOR_PEER: "sharing:errors.twinWaitingForPeer",
    SHARE_TWIN_KEY_TAKEN: "sharing:errors.twinKeyTaken",
    SHARE_REMOTE_CONFLICT_STALE: "sharing:errors.conflictStale",
    // A trip that came from another server is shared on from its home (F-S4e).
    SHARE_REMOTE_NOT_HOME: "sharing:errors.notHomeLocal",
    // A shared document refused on apply (2026-11-29): said as itself, nothing was taken.
    SHARE_DOCUMENT_TOO_LARGE: "sharing:sharedDocument.errors.SHARE_DOCUMENT_TOO_LARGE",
    SHARE_DOCUMENT_TYPE_REFUSED: "sharing:sharedDocument.errors.SHARE_DOCUMENT_TYPE_REFUSED",
    SHARE_DOCUMENT_HASH_MISMATCH: "sharing:sharedDocument.errors.SHARE_DOCUMENT_HASH_MISMATCH",
    SHARE_DOCUMENT_UNAVAILABLE: "sharing:sharedDocument.errors.SHARE_DOCUMENT_UNAVAILABLE",
    SHARE_DOCUMENT_BUDGET: "sharing:sharedDocument.errors.SHARE_DOCUMENT_BUDGET",
    SHARE_DOCUMENT_QUOTA: "sharing:sharedDocument.errors.SHARE_DOCUMENT_QUOTA",
  });
}

/**
 * The facts a refused undo or conflict answer names (`SHARE_UNDO_STALE`,
 * `SHARE_REMOTE_CONFLICT_STALE` carry them in `fields`, comma-separated) — so
 * the message can say WHAT changed since.
 */
export function staleUndoFields(
  err: unknown,
  code: "SHARE_UNDO_STALE" | "SHARE_REMOTE_CONFLICT_STALE" = "SHARE_UNDO_STALE"
): string[] {
  const data = (err as { response?: { data?: { code?: string; fields?: unknown } } } | null)
    ?.response?.data;
  if (data?.code !== code || typeof data.fields !== "string") return [];
  return data.fields.split(",").filter(Boolean);
}

/**
 * The copy key for why sharing with a person is not possible yet. The server
 * says `consentMissing` for every request that is not open or accepted; the
 * person's consent state tells a request never sent from one that was declined
 * or withdrawn — "has not agreed yet" is false for the last two.
 */
export function shareBlockKey(p: Pick<TripPerson, "shareBlockedBy" | "consent">): string | null {
  if (p.shareBlockedBy !== "consentMissing") return p.shareBlockedBy;
  if (p.consent === "declined") return "consentDeclined";
  if (p.consent === "withdrawn") return "consentWithdrawn";
  return "consentMissing";
}
