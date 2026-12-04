import type {
  SourceCardId,
  SourceCardState,
  SourceColumnId,
  SourceReasonCode,
} from "../../shared/sourcesBoard";
import { api } from "./client";

/**
 * "Quellen & Automatik": `GET /api/v1/sources/overview` (spec
 * 2026-12-04-sources-and-automation.md, phase 2). Bare response family (ADR 0001).
 * The server owns every card's state and reason code; the copy lives in the `sources`
 * namespace (`components/Settings/sources/sourcesModel.ts` maps a code to its key).
 */

export interface SourceCardDto {
  id: SourceCardId;
  column: SourceColumnId;
  state: SourceCardState;
  code: SourceReasonCode;
  values: Record<string, string | number>;
  /** `code` while the card is not active (idle, error, unknown, demo); null when active. */
  idleReason: SourceReasonCode | null;
  fix: string | null;
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
}

export interface SourcesSetupFacts {
  calendarSources: number;
  calendarBusinessRule: boolean;
  mailConnected: boolean;
  mailboxWithoutAuthserv: boolean;
  plugins: number;
  photosConnected: boolean;
  phoneUnpaired: boolean;
  travTrackHeld: boolean;
}

export interface SourcesOverview {
  generatedAt: string;
  demo: boolean;
  cards: SourceCardDto[];
  setup: SourcesSetupFacts;
}

export async function fetchSourcesOverview(): Promise<SourcesOverview> {
  return (await api.get<SourcesOverview>("/sources/overview")).data;
}
