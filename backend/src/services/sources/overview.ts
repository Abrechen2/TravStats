/**
 * `GET /api/v1/sources/overview`: the whole "Quellen & Automatik" board in one
 * answer (spec 2026-12-04, phase 2) — the cards with their states and reasons, and
 * the few facts the guided setup plans from. Stored state only (`facts.ts`).
 */
import { buildSourceCards, type SourceCardView } from "./cards";
import { loadSourcesFacts, type SourcesFacts } from "./facts";

/** What the guided setup "Was nutzt du?" needs; a group that could not be read counts as absent. */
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
  cards: SourceCardView[];
  setup: SourcesSetupFacts;
}

export function setupFactsOf(facts: SourcesFacts): SourcesSetupFacts {
  const mail = facts.mail.ok ? facts.mail.value : null;
  return {
    calendarSources: facts.calendar.ok
      ? facts.calendar.value.sources.filter((s) => s.enabled).length
      : 0,
    calendarBusinessRule: facts.workSetup.ok && facts.workSetup.value.calendarBusinessRule,
    mailConnected: mail !== null && (mail.source !== null || mail.address),
    mailboxWithoutAuthserv: mail?.source ? !mail.source.authservId?.trim() : false,
    plugins: facts.plugins.ok ? facts.plugins.value.plugins.filter((p) => p.enabled).length : 0,
    photosConnected: facts.photos.ok && facts.photos.value.connected.length > 0,
    phoneUnpaired:
      facts.readiness.ok && facts.readiness.value.get("user.phonePaired")?.status === "needsAction",
    travTrackHeld: facts.location.ok && facts.location.value.travTrackHeld,
  };
}

export async function buildSourcesOverview(
  userId: string,
  isAdmin: boolean,
  now: Date = new Date()
): Promise<SourcesOverview> {
  const facts = await loadSourcesFacts(userId, isAdmin);
  return {
    generatedAt: now.toISOString(),
    demo: facts.demo,
    cards: buildSourceCards(facts),
    setup: setupFactsOf(facts),
  };
}
