import type { RemoteMember, RosterPerson } from "../../types/sharingRemote";

/** `https://trav.example.org/` → `trav.example.org`. */
export const originHost = (origin: string): string =>
  origin.replace(/^https?:\/\//, "").replace(/\/$/, "");

/**
 * The same person in the member list and in the roster: they carry the same server and name, and
 * the two lists used to draw them twice (UAT 2026-11-29). The roster has no account id by design.
 */
export function isSamePerson(m: RemoteMember, p: RosterPerson): boolean {
  return (
    originHost(m.origin).toLowerCase() === originHost(p.origin).toLowerCase() &&
    m.displayName.trim().toLowerCase() === p.displayName.trim().toLowerCase()
  );
}

/**
 * The one status badge of a linked person: connected, paused or waiting — or, for a membership
 * that has ended (declined, left, revoked), its own state word.
 */
export function linkBadge(
  m: RemoteMember,
  rostered?: RosterPerson
): { key: string; color: string } {
  if (m.state === "invited" || rostered?.relation === "pending")
    return { key: "badge.waiting", color: "var(--ts-warn)" };
  if (m.state === "active")
    return m.delivery.state === "paused"
      ? { key: "badge.paused", color: "var(--ts-warn)" }
      : { key: "badge.connected", color: "var(--ts-good)" };
  if (m.state === "unreachable" || m.state === "suspended")
    return { key: "badge.paused", color: "var(--ts-warn)" };
  return { key: `state.${m.state}`, color: "var(--ts-muted)" };
}

/**
 * The roster entry that is this member — only when the name and server pick out exactly one person
 * on each side. The roster carries no account id, so two people of the same name on one server
 * cannot be told apart; they stay two rows rather than getting each other's accept/decline buttons.
 */
export function rosterEntryOf(
  m: RemoteMember,
  members: readonly RemoteMember[],
  roster: readonly RosterPerson[]
): RosterPerson | undefined {
  const entries = roster.filter((p) => isSamePerson(m, p));
  const twins = members.filter((o) => entries.some((p) => isSamePerson(o, p)) && isSameName(o, m));
  return entries.length === 1 && twins.length === 1 ? entries[0] : undefined;
}

const isSameName = (a: RemoteMember, b: RemoteMember): boolean =>
  originHost(a.origin).toLowerCase() === originHost(b.origin).toLowerCase() &&
  a.displayName.trim().toLowerCase() === b.displayName.trim().toLowerCase();
