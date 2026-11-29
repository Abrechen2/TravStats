import type { IconName } from "../ui/icons/lucide";
import type { ShareNotice } from "../../types/sharing";

/**
 * Which sharing notices still ask something of the reader (owner, rc.52): an unread one, an
 * undecided conflict, an unanswered possible duplicate. Everything else is done and collapses
 * into one line in the inbox's "Erledigt" box.
 */
export function isNoticeOpen(n: ShareNotice): boolean {
  if (n.readAt === null) return true;
  if (n.undoneAt !== null) return false;
  if (n.kind === "conflict") return true;
  return (
    n.kind === "created" && !!n.after?.possibleDuplicate && !n.after.possibleDuplicate.resolved
  );
}

const NS = "sharing:inbox";

/** The done line's short result, as an i18n key. */
export function doneResultKey(n: ShareNotice): string {
  const after = n.after ?? {};
  if (n.kind === "conflict") {
    if (after.resolution === "mine") return `${NS}.done.conflictMine`;
    if (after.resolution === "theirs") return `${NS}.done.conflictTheirs`;
    return `${NS}.done.conflictSettled`;
  }
  const dup = n.kind === "created" ? after.possibleDuplicate?.resolved : undefined;
  if (dup) return `${NS}.done.${dup === "linked" ? "merged" : "keptBoth"}`;
  if (n.kind === "deleted" && n.undoneAt !== null) return `${NS}.done.copyDeleted`;
  if (n.undoneAt !== null) return `${NS}.done.undone`;
  if (n.kind === "shared" && after.linked) return `${NS}.done.linked`;
  return `${NS}.notices.kinds.${n.kind}`;
}

const KIND_ICON: Record<ShareNotice["kind"], IconName> = {
  shared: "users",
  created: "plus",
  updated: "pencil",
  deleted: "x",
  left: "log-out",
  conflict: "git-merge",
  "add-request": "user",
};

export const doneIcon = (n: ShareNotice): IconName =>
  n.kind === "created" && n.after?.possibleDuplicate?.resolved ? "git-merge" : KIND_ICON[n.kind];
