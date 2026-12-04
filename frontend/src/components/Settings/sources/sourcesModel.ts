import { calendarFailureKey } from "../../../lib/api/calendarSources";
import { MAIL_SOURCE_ERRORS } from "../../../lib/api/mailIntake";
import type { SourceCardDto, SourcesOverview } from "../../../lib/api/sources";
import { pluginFailureKey } from "../../../lib/api/suggestionPlugins";
import type { TripPurposes } from "../../../lib/api/types";
import { CHECK_CATALOGUE } from "../../../shared/readinessCatalogue";
import {
  SOURCE_CARD_IDS,
  SOURCE_EDGES,
  SOURCE_FIX,
  type SourceCardId,
  type SourceCardState,
  type SourceColumnId,
  type SourceEdge,
} from "../../../shared/sourcesBoard";

/**
 * "Quellen & Automatik" (spec 2026-12-04-sources-and-automation.md, option A). Since
 * phase 2 the server decides every card — its state, the stable reason code and the
 * setting that fixes it (`GET /api/v1/sources/overview`). This module only turns a
 * reason code into its copy and lights the arrows of the dependency table.
 */

/** The section index of the wiki; the per-source pages come later (spec §6). */
export const WIKI_SECTION_URL = "https://travstats.de/docs/sources-and-automation/";

export type ColumnId = SourceColumnId;
export { SOURCE_COLUMNS as COLUMNS } from "../../../shared/sourcesBoard";
export type CardId = SourceCardId;
export type CardState = SourceCardState;
export type SourceCard = SourceCardDto;

/** Where each card's setting lives (the shared table). */
export const FIX = SOURCE_FIX;

/** An i18n key with its namespace (`sources:…`, `readiness:…`) and its values. */
export interface Line {
  key: string;
  values?: Record<string, string | number>;
}

/** What the board and the guided setup read: the server's answer plus the live switches. */
export interface SourcesFacts {
  overview: SourcesOverview;
  switches: {
    trips: boolean;
    tripPurposes: TripPurposes;
    stays: boolean;
    journeySuggestions: boolean;
  };
  isAdmin: boolean;
}

const str = (v: string | number | undefined): string | undefined =>
  typeof v === "string" ? v : undefined;

function mailErrorKey(kind: string | undefined): string {
  const known = kind !== undefined && (MAIL_SOURCE_ERRORS as readonly string[]).includes(kind);
  return known ? `mailIntake:errors.${kind}` : "mailIntake:errors.protocol_error";
}

function checkLine(card: SourceCardDto): Line {
  const entry = CHECK_CATALOGUE.find((c) => c.id === card.values.checkId);
  if (!entry) return { key: "sources:reason.unreadable" };
  const count = card.values.count;
  return typeof count === "number"
    ? { key: `readiness:${entry.titleKey}`, values: { count } }
    : { key: `readiness:${entry.titleKey}` };
}

/** A card's sentence: `sources:<code>`, or the catalogue that owns a foreign code's copy. */
export function reasonLine(card: SourceCardDto): Line {
  switch (card.code) {
    case "error.calendar":
      return {
        key: `suggestionSources:${calendarFailureKey(str(card.values.kind), str(card.values.code))}`,
      };
    case "error.mail":
      return { key: mailErrorKey(str(card.values.kind)) };
    case "error.plugins":
      return { key: `suggestionSources:${pluginFailureKey(str(card.values.outcome))}` };
    case "reason.check":
      return checkLine(card);
    default:
      return Object.keys(card.values).length > 0
        ? { key: `sources:${card.code}`, values: card.values }
        : { key: `sources:${card.code}` };
  }
}

/** The cards in reading order; a card the server did not send is left out, never invented. */
export function orderedCards(overview: SourcesOverview): SourceCardDto[] {
  const byId = new Map(overview.cards.map((c) => [c.id, c]));
  return SOURCE_CARD_IDS.flatMap((id) => {
    const card = byId.get(id);
    return card ? [card] : [];
  });
}

const ACTIVE: ReadonlySet<CardState> = new Set(["ready", "info"]);

export interface BoardEdge extends SourceEdge {
  lit: boolean;
}

/** The arrows of the dependency table; lit when both ends are active. */
export function boardEdges(cards: readonly SourceCardDto[]): BoardEdge[] {
  const state = new Map(cards.map((c) => [c.id, c.state]));
  return SOURCE_EDGES.flatMap((e) => {
    const from = state.get(e.from);
    const to = state.get(e.to);
    if (!from || !to) return [];
    return [{ ...e, lit: ACTIVE.has(from) && ACTIVE.has(to) }];
  });
}
