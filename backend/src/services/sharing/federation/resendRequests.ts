/**
 * Which resends this server asked for (rc.52 resync, `share-resend`). A resend the person here
 * asked for is applied directly even in confirm mode — they asked. The other server cannot say so
 * itself: a flag on the wire would let any admitted peer skip the person's confirmation. So the
 * asking side remembers each key it requested, per peer and person, and a resend counts as asked
 * only when it matches one of them; each match is used once.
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

const keyOf = (origin: string, userId: string, entity: ShareEntity, shareKey: string) =>
  `${origin}\u0000${userId}\u0000${entity}\u0000${shareKey}`;

function prune(now: number): void {
  for (const [k, at] of requests) if (now - at > REQUEST_TTL_MS) requests.delete(k);
  // Oldest first (insertion order): drop beyond the cap.
  for (const k of requests.keys()) {
    if (requests.size <= MAX_REQUESTS) break;
    requests.delete(k);
  }
}

/** Remember the keys `userId` here is asking `origin` to send again. */
export function rememberRequested(
  origin: string,
  userId: string,
  refs: readonly { entity: ShareEntity; shareKey: string }[]
): void {
  const now = Date.now();
  for (const r of refs) {
    const k = keyOf(origin, userId, r.entity, r.shareKey);
    requests.delete(k);
    requests.set(k, now);
  }
  prune(now);
}

/** Whether `userId` here asked `origin` for this entry; a match is consumed. */
export function takeRequested(
  origin: string,
  userId: string,
  entity: ShareEntity,
  shareKey: string
): boolean {
  const k = keyOf(origin, userId, entity, shareKey);
  const at = requests.get(k);
  if (at === undefined) return false;
  requests.delete(k);
  return Date.now() - at <= REQUEST_TTL_MS;
}
