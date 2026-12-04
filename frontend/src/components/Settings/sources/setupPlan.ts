import type { TripPurposes } from "../../../lib/api/types";
import { FIX, type Line, type SourcesFacts } from "./sourcesModel";

/**
 * The guided setup "Was nutzt du?" (spec option B): from what the account says it
 * uses, the account switches to turn on and the steps still missing.
 *
 * It only ever writes the account's OWN switches (trip suggestions, their
 * purposes, stay suggestions). Connecting a source — a calendar, a mailbox, a
 * photo library, a plugin — stores a secret and reaches a third party, so that
 * stays a step the user takes on the source's own page, behind its own consent
 * gate. This module has no way to call such an endpoint, and its test holds it.
 */

export type SetupChoice = "calendar" | "mail" | "photos" | "track" | "plugins";
export const SETUP_CHOICES: readonly SetupChoice[] = [
  "calendar",
  "mail",
  "photos",
  "track",
  "plugins",
];

export type SetupSwitch =
  | { key: "trips"; value: boolean }
  | { key: "tripPurposes"; value: TripPurposes }
  | { key: "stays"; value: boolean };

export interface SetupStep {
  id: string;
  line: Line;
  /** null where the account cannot do it itself (the server does not offer it). */
  fix: string | null;
}

export interface SetupPlan {
  switches: SetupSwitch[];
  steps: SetupStep[];
}

const step = (id: string, fix: string | null): SetupStep => ({
  id,
  line: { key: `sources:setup.step.${id}` },
  fix,
});

const PHONE_PAGE = "/settings/telefone";

/** The readiness check "Telefon gekoppelt" still open. */
const phoneUnpaired = (facts: SourcesFacts): boolean =>
  facts.readiness.ok &&
  facts.readiness.value.some((i) => i.id === "user.phonePaired" && i.status === "needsAction");

function missingSteps(choices: ReadonlySet<SetupChoice>, facts: SourcesFacts): SetupStep[] {
  const steps: SetupStep[] = [];
  // Only an active source helps: a paused one is as missing as none.
  const calendarSources = facts.calendar.ok
    ? facts.calendar.value.sources.filter((s) => s.enabled).length
    : 0;
  const businessRule = facts.trips.ok && facts.trips.value.workSetup?.calendarBusinessRule === true;
  const mail = facts.mail.ok ? facts.mail.value : null;
  const plugins = facts.plugins.ok
    ? facts.plugins.value.plugins.filter((p) => p.enabled).length
    : 0;
  const photos =
    facts.services.ok &&
    facts.services.value.connections.some(
      (c) =>
        (c.id === "immich" || c.id === "photoprism") &&
        c.configured &&
        !c.accountDisabled &&
        c.effectiveSource !== "off"
    );

  if (choices.has("calendar")) {
    if (calendarSources === 0) steps.push(step("calendarSource", FIX.calendar));
    if (!businessRule) steps.push(step("calendarBusinessRule", FIX.calendar));
  }
  if (choices.has("mail")) {
    if (!mail?.source && !mail?.address) steps.push(step("mailbox", FIX.mail));
    else if (mail.source && !mail.source.authservId) steps.push(step("authserv", FIX.mail));
  }
  if (choices.has("photos") && !photos) steps.push(step("photoLibrary", FIX.photos));
  if (choices.has("track")) {
    if (!facts.travTrackHeld)
      steps.push(step("travtrackOffer", facts.isAdmin ? FIX.travtrackOffer : null));
    else if (phoneUnpaired(facts)) steps.push(step("phone", PHONE_PAGE));
    if (!facts.switches.journeySuggestions) steps.push(step("journeys", FIX.journeys));
  }
  if (choices.has("plugins") && plugins === 0) steps.push(step("plugin", FIX.plugins));
  return steps;
}

function switchesFor(choices: ReadonlySet<SetupChoice>, facts: SourcesFacts): SetupSwitch[] {
  if (choices.size === 0) return [];
  const { trips, tripPurposes, stays } = facts.switches;
  const out: SetupSwitch[] = [];
  if (!trips) out.push({ key: "trips", value: true });
  // A business source makes business trips worth suggesting, backed by that source.
  const businessSource = choices.has("calendar") || choices.has("plugins");
  const next: TripPurposes = {
    business: businessSource ? { enabled: true, requireEvidence: true } : tripPurposes.business,
    // Suggestions with no purpose switched on propose nothing (spec G14).
    private: {
      enabled: tripPurposes.private.enabled || (!tripPurposes.business.enabled && !businessSource),
    },
  };
  const changed =
    next.business.enabled !== tripPurposes.business.enabled ||
    next.business.requireEvidence !== tripPurposes.business.requireEvidence ||
    next.private.enabled !== tripPurposes.private.enabled;
  if (changed) out.push({ key: "tripPurposes", value: next });
  if (choices.has("track") && !stays) out.push({ key: "stays", value: true });
  return out;
}

export function planSetup(choices: ReadonlySet<SetupChoice>, facts: SourcesFacts): SetupPlan {
  return { switches: switchesFor(choices, facts), steps: missingSteps(choices, facts) };
}
