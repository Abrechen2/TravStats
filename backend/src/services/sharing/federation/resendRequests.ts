/**
 * Which resends this server asked for (rc.52 resync, `share-resend`). A resend the person here
 * asked for is applied directly even in confirm mode — they asked. The other server cannot say so
 * itself: a flag on the wire would let any admitted peer skip the person's confirmation. So the
 * asking side remembers each key it requested, per peer, person and trip, and a resend counts as
 * asked only when it matches one of them. A match is consumed only once the receiving transaction
 * commits (`consumeRequested` from serveOnce's `after`): a delivery that rolls back and is retried
 * still counts as asked, and a later resend of the same key — after the person removed the entry —
 * does not.
 *
 * Kept in memory on purpose: a restart or an expiry only means the entry waits as a pending create
 * (fail closed), never that something unasked lands.
 */
import type { ShareEntity } from "../shareTypes";

/** A resend arrives through the outbox within minutes; a day is generous. */
const REQUEST_TTL_MS = 24 * 60 * 60 * 1000;
/** Bounds memory on a server whose peers never answer. */
const MAX_REQUESTS = 50_000;

const requests = new Map<string, number>();

const keyOf = (
  origin: string,
  userId: string,
  tripId: string,
  entity: ShareEntity,
  shareKey: string
) => [origin, userId, tripId, entity, shareKey].join("\u0000");

function prune(now: number): void {
  for (const [k, at] of requests) if (now - at > REQUEST_TTL_MS) requests.delete(k);
  // Oldest first (insertion order): drop beyond the cap.
  for (const k of requests.keys()) {
    if (requests.size <= MAX_REQUESTS) break;
    requests.delete(k);
  }
}

/** Remember the keys `userId` here is asking `origin` to send again into their trip `tripId`. */
export function rememberRequested(
  origin: string,
  userId: string,
  tripId: string,
  refs: readonly { entity: ShareEntity; shareKey: string }[]
): void {
  const now = Date.now();
  for (const r of refs) {
    const k = keyOf(origin, userId, tripId, r.entity, r.shareKey);
    requests.delete(k);
    requests.set(k, now);
  }
  prune(now);
}

/** Whether `userId` here asked `origin` for this entry of their trip `tripId`. */
export function wasRequested(
  origin: string,
  userId: string,
  tripId: string,
  entity: ShareEntity,
  shareKey: string
): boolean {
  const at = requests.get(keyOf(origin, userId, tripId, entity, shareKey));
  return at !== undefined && Date.now() - at <= REQUEST_TTL_MS;
}

/** The request is answered: a later resend of this key is an ordinary create again. */
export function consumeRequested(
  origin: string,
  userId: string,
  tripId: string,
  entity: ShareEntity,
  shareKey: string
): void {
  requests.delete(keyOf(origin, userId, tripId, entity, shareKey));
}
