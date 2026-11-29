import type { PendingChange, PendingItem } from "../../types/sharingPending";
import { distinctPair } from "../sharing/noticeValues";
import { formatLinkValue, linkFieldLabel } from "../sharing/linkValues";
import { locationPhrase, plainChanges, type PlainRow } from "../sharing/plainChanges";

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

/** One line of a card: a create, a delete, or a fact (a "Lage" row stands for two). */
export interface PendingRow {
  /** Every change id the row's buttons and tick send. */
  ids: string[];
  /** The first of them: kind, entry and flags come from it. */
  change: PendingChange;
  conflict: boolean;
  downgrade: boolean;
  plain: PlainRow | null;
}

export interface PendingRows {
  rows: PendingRow[];
  /** Differences with no visible effect, counted on the card and never listed. */
  hiddenIds: string[];
}

/**
 * The card's rows (owner, 2026-11-29): a create or delete as it is, the facts of one entry through
 * `plainChanges` — latitude and longitude as one row, no raw field name, nothing that reads the
 * same on both sides.
 */
export function pendingRows(item: PendingItem, locale: string, t: Translate): PendingRows {
  const hiddenIds: string[] = [];
  const isFact = (c: PendingChange) => c.kind === "update" && !!c.here && !!c.there;
  const entryOf = (c: PendingChange) => `${c.entityType}:${c.entryId ?? c.label ?? ""}`;
  const plainByChange = new Map<string, PlainRow>();
  const entries = new Map<string, PendingChange[]>();
  for (const c of item.changes.filter(isFact))
    entries.set(entryOf(c), [...(entries.get(entryOf(c)) ?? []), c]);
  for (const changes of entries.values()) {
    const { rows: plain, hidden } = plainChanges(
      changes.map((c) => ({
        key: c.id,
        field: c.field ?? "",
        here: c.here,
        there: c.there,
        keep: c.conflict || c.downgrade,
      })),
      locale,
      t
    );
    hiddenIds.push(...hidden.map((h) => h.key));
    for (const p of plain) for (const key of p.keys) plainByChange.set(key, p);
  }
  // In the order the server sent them: a row sits where its first change sat.
  const rows: PendingRow[] = [];
  const seen = new Set<PlainRow>();
  for (const change of item.changes) {
    if (!isFact(change)) {
      rows.push({
        ids: [change.id],
        change,
        conflict: change.conflict,
        downgrade: change.downgrade,
        plain: null,
      });
      continue;
    }
    const p = plainByChange.get(change.id);
    if (!p || seen.has(p)) continue;
    seen.add(p);
    const own = item.changes.filter((c) => p.keys.includes(c.id));
    rows.push({
      ids: p.keys,
      change: own[0],
      conflict: own.some((c) => c.conflict),
      downgrade: own.some((c) => c.downgrade),
      plain: p,
    });
  }
  return { rows, hiddenIds };
}

/** An open item with nothing left to decide goes to "Erledigt", never as an empty card. */
export const hasOpenRows = (item: PendingItem, locale: string, t: Translate): boolean =>
  item.decidedAt === null && pendingRows(item, locale, t).rows.length > 0;

/** The line under a fact: what happens to the reader's own entry when they click Übernehmen. */
export function applySentence(row: PendingRow, locale: string, t: Translate): string {
  const { change, plain } = row;
  const entry = change.label ?? t("sharing:inbox.notices.unknownEntry");
  if (change.kind === "create") return t("sharing:plain.applyCreate", { entry });
  if (change.kind === "delete") return t("sharing:plain.applyDelete", { entry });
  if (!plain) return "";
  if (plain.location) return locationPhrase(plain.location, locale, t, "locationApply");
  if (plain.here === "—") return t("sharing:plain.applyFromEmpty", { new: plain.there });
  if (plain.there === "—") return t("sharing:plain.applyToEmpty", { old: plain.here });
  return t("sharing:plain.applyValue", { new: plain.there, old: plain.here });
}

/** The row's heading: the entry and what about it changes. */
export function rowTitle(row: PendingRow, t: Translate): string {
  return row.plain && row.change.kind === "update"
    ? `${row.change.label ?? t("sharing:inbox.notices.unknownEntry")} · ${row.plain.label}`
    : changeTitle(row.change, t);
}
