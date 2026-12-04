import type { SourceCardDto, SourcesOverview } from "../../../../lib/api/sources";
import {
  SOURCE_CARD_COLUMN,
  SOURCE_CARD_IDS,
  SOURCE_FIX,
  type SourceCardId,
} from "../../../../shared/sourcesBoard";
import type { SourcesFacts } from "../sourcesModel";

const READY_CODE: Readonly<Record<SourceCardId, SourceCardDto["code"]>> = {
  calendar: "ready.calendar",
  mail: "ready.mailbox",
  plugins: "ready.plugins",
  travtrack: "ready.travtrack",
  photos: "ready.photos",
  chains: "ready.chains",
  calendarRules: "ready.rulesBusiness",
  purposes: "info.purposes",
  pluginEvidence: "ready.pluginEvidence",
  mailClasses: "ready.mailClasses",
  tripSuggestions: "ready.tripSuggestions",
  placeVisits: "ready.placeVisits",
  documents: "ready.documents",
  journeys: "ready.journeys",
};

/** One card as the server sends it; ready unless told otherwise. */
export function card(id: SourceCardId, over: Partial<SourceCardDto> = {}): SourceCardDto {
  const code = over.code ?? READY_CODE[id];
  const state = over.state ?? (code.startsWith("info.") ? "info" : "ready");
  return {
    id,
    column: SOURCE_CARD_COLUMN[id],
    state,
    code,
    values: {},
    idleReason: state === "ready" || state === "info" ? null : code,
    fix: id === "calendar" ? SOURCE_FIX.calendar : null,
    lastSuccessAt: null,
    lastErrorAt: null,
    ...over,
  };
}

export function overview(
  cards: Partial<Record<SourceCardId, Partial<SourceCardDto>>> = {},
  setup: Partial<SourcesOverview["setup"]> = {}
): SourcesOverview {
  return {
    generatedAt: "2026-12-04T10:00:00.000Z",
    demo: false,
    cards: SOURCE_CARD_IDS.map((id) => card(id, cards[id])),
    setup: {
      calendarSources: 1,
      calendarBusinessRule: true,
      mailConnected: true,
      mailboxWithoutAuthserv: false,
      plugins: 1,
      photosConnected: true,
      phoneUnpaired: false,
      travTrackHeld: true,
      ...setup,
    },
  };
}

/** A fully set-up account: every source connected and every outcome on. */
export function readyFacts(over: Partial<SourcesFacts> = {}): SourcesFacts {
  return {
    overview: overview(),
    switches: {
      trips: true,
      tripPurposes: {
        business: { enabled: true, requireEvidence: true },
        private: { enabled: true },
      },
      stays: true,
      journeySuggestions: true,
    },
    isAdmin: false,
    ...over,
  };
}
