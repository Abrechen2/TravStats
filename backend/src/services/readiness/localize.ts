import type { Request } from "express";
import deCopy from "../../shared/readiness.de.json";
import enCopy from "../../shared/readiness.en.json";
import { serializeTime, type TimeValue } from "../../shared/time/wire";
import {
  CHECK_ACTION_CODES,
  NOTE_NO_ACTION_CODES,
  type NoActionCode,
  type ReadinessActionCode,
} from "./actionCodes";
import type { CheckId, NoteId } from "../../shared/readinessCatalogue";
import type { ReadinessItem, ReadinessNote, ReadinessView } from "./evaluate";

/**
 * The copy a readiness item or note carries on the wire, chosen by
 * `Accept-Language` (de | en, default de) from the SAME catalogue text the web
 * renders: `frontend/src/i18n/resources/{de,en}/readiness.json`, mirrored
 * byte-identically in `shared/readiness.{de,en}.json` (a frontend test holds
 * the two together). The Companion shows `text` as it comes and builds no
 * sentence of its own.
 */
export type ReadinessLanguage = "de" | "en";

const COPY: Record<ReadinessLanguage, unknown> = { de: deCopy, en: enCopy };

export function readinessLanguageOf(req: Pick<Request, "acceptsLanguages">): ReadinessLanguage {
  return req.acceptsLanguages("de", "en") === "en" ? "en" : "de";
}

/** Dotted key into the copy tree; the web's `readiness:` namespace prefix is optional. */
function lookup(tree: unknown, key: string): unknown {
  return key
    .replace(/^readiness:/, "")
    .split(".")
    .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], tree);
}

/**
 * i18next's own plural rule for these two languages (`_one` / `_other`) and its
 * `{{count}}` interpolation — the only placeholder a check's copy uses; a test
 * fails on a catalogue string that keeps another one.
 */
function resolve(language: ReadinessLanguage, key: string, count: number | null): string | null {
  const tree = COPY[language];
  if (count !== null) {
    const form = new Intl.PluralRules(language).select(count);
    const plural = lookup(tree, `${key}_${form}`);
    if (typeof plural === "string") return plural.replaceAll("{{count}}", String(count));
  }
  const plain = lookup(tree, key);
  if (typeof plain !== "string") return null;
  return count === null ? plain : plain.replaceAll("{{count}}", String(count));
}

export interface ReadinessText {
  title: string | null;
  description: string | null;
  /** The button's words; null when there is no button (blocked item, note without action). */
  actionLabel: string | null;
}

const stamp = (iso: string | null, zone: string): TimeValue | null =>
  iso === null ? null : serializeTime(new Date(iso), zone, "minute");

export type LocalizedReadinessItem = ReadinessItem & {
  text: ReadinessText;
  actionCode: ReadinessActionCode | null;
  times: { checkedAt: TimeValue | null; until: TimeValue | null };
};

export type LocalizedReadinessNote = ReadinessNote & {
  text: ReadinessText;
  noActionCode: NoActionCode | null;
  noActionText: string | null;
};

function itemOf(
  item: ReadinessItem,
  language: ReadinessLanguage,
  zone: string
): LocalizedReadinessItem {
  const unknown = item.status === "unknown" && !item.failure;
  const label = item.actionKey
    ? resolve(language, item.actionKey, item.count)
    : resolve(language, unknown ? "checkNow" : "openAction", null);
  return {
    ...item,
    text: {
      title: resolve(language, item.titleKey, item.count),
      description: resolve(language, item.consequenceKey, item.count),
      // A blocked item has no `action`, so no button either.
      actionLabel: item.action === null ? null : label,
    },
    actionCode: item.action === null ? null : CHECK_ACTION_CODES[item.id as CheckId],
    times: {
      checkedAt: stamp(item.checkedAt, zone),
      until: item.userState?.kind === "snoozed" ? stamp(item.userState.until, zone) : null,
    },
  };
}

function noteOf(note: ReadinessNote, language: ReadinessLanguage): LocalizedReadinessNote {
  const noActionCode =
    note.action === null ? (NOTE_NO_ACTION_CODES[note.id as NoteId] ?? null) : null;
  return {
    ...note,
    text: {
      title: resolve(language, note.beforeKey, null),
      description: resolve(language, note.afterKey, null),
      actionLabel: note.action === null ? null : resolve(language, "openAction", null),
    },
    noActionCode,
    noActionText: noActionCode ? resolve(language, `noActionReasons.${noActionCode}`, null) : null,
  };
}

/** The view with `text`, `actionCode`, `noActionCode` and `times` added; every existing field is untouched. */
export function localizeReadinessView(
  view: ReadinessView,
  language: ReadinessLanguage,
  zone: string
): Omit<ReadinessView, "items" | "notes"> & {
  items: LocalizedReadinessItem[];
  notes: LocalizedReadinessNote[];
} {
  return {
    ...view,
    items: view.items.map((i) => itemOf(i, language, zone)),
    notes: view.notes.map((n) => noteOf(n, language)),
  };
}
