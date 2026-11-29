import type { PendingChange, PendingItem } from "../../types/sharingPending";
import { distinctPair } from "../sharing/noticeValues";
import { formatLinkValue, linkFieldLabel } from "../sharing/linkValues";

type Translate = (key: string, options?: Record<string, unknown>) => string;

const NS = "sharing:inbox.pending";

/** Who sent an item's changes: an account here, or a person on another server. */
export function senderName(item: PendingItem, t: Translate): string {
  if (item.actor) return item.actor.displayName;
  const remote = item.remoteActor;
  if (!remote) return t("sharing:inbox.notices.someone");
  return t(`sharing:inbox.notices.${remote.via ? "remoteNameVia" : "remoteName"}`, {
    name: remote.displayName,
    origin: remote.origin,
    via: remote.via,
  });
}

/** Ticked before the person touches anything: not a downgrade, not a delete (owner rule). */
export const tickedByDefault = (c: PendingChange): boolean => !c.downgrade && c.kind !== "delete";

/** The two values of an update, never reading the same (unrounded when they would). */
export function changeValues(
  change: PendingChange,
  locale: string,
  t: Translate
): [string, string] | null {
  if (!change.here || !change.there) return null;
  const [here, there] = distinctPair(change.here, change.there, (v, exact) =>
    formatLinkValue(v, locale, t, exact)
  );
  // Still the same after the app's own formatting (a line of equal quality): the raw values.
  if (here === there && change.exact) return [change.exact.here, change.exact.there];
  return [here, there];
}

/** A file size as "230 KB" / "1.2 MB". */
export function fileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** What a change is about: the entry and, for an update, the fact. */
export function changeTitle(change: PendingChange, t: Translate): string {
  const entry = change.label ?? t("sharing:inbox.notices.unknownEntry");
  if (change.kind === "create" && change.document)
    return t("sharing:sharedDocument.label", {
      name: change.document.name ?? entry,
      format: change.document.format.toUpperCase(),
      size: fileSize(change.document.sizeBytes),
    });
  if (change.kind === "create") return t(`${NS}.created`, { entry });
  if (change.kind === "delete")
    return t(`${NS}.${change.reason === "movedOut" ? "movedOut" : "deleted"}`, { entry });
  return `${entry} · ${linkFieldLabel(change.field ?? "", t)}`;
}
