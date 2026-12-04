/**
 * The "why is it quiet" checks of "Quellen & Automatik" (spec
 * 2026-12-04-sources-and-automation.md, R7, R8, G14): an enabled mailbox with no
 * authserv-id never attaches an original, trip suggestions with neither purpose on
 * propose nothing, a calendar with no rule gives no purpose, and a source whose last
 * read failed delivers nothing. Read from stored state only — the last status each
 * source wrote — never by asking the source again.
 */
import { prisma } from "../../db";
import { readPurposes } from "../settings/suggestionSwitches";
import type { CheckImpl } from "./types";

/** A calendar source's stored status that delivered events (`services/calendar/errors.ts`). */
const CALENDAR_OK = new Set(["ok", "partial"]);
/** A plugin's stored outcome that is an answer, not a failure (`services/plugins/client.ts`). */
const PLUGIN_OK = new Set(["ok", "empty"]);

export const calendarFailed = (lastStatus: string | null): boolean =>
  lastStatus !== null && !CALENDAR_OK.has(lastStatus);

export const pluginFailed = (lastOutcome: string | null): boolean =>
  lastOutcome !== null && !PLUGIN_OK.has(lastOutcome);

/**
 * The rules that can match an event of an ENABLED source: a rule bound to a paused
 * source gives no purpose, while a keyword rule with no source matches any calendar.
 */
export const applicableCalendarRules = (userId: string) => ({
  userId,
  OR: [{ sourceId: null }, { source: { enabled: true } }],
});

export interface SourceReadinessFacts {
  /** The account's own IMAP folder; null when it has none. */
  mailbox: { enabled: boolean; hasAuthservId: boolean; failing: boolean } | null;
  tripSuggestions: { enabled: boolean; purposesOff: boolean };
  enabledCalendarSources: number;
  /** Rules that apply to an enabled source (`applicableCalendarRules`). */
  calendarRules: number;
  /** Enabled calendar sources, plugins and the mailbox. */
  enabledSources: number;
  /** Of those, the ones whose last stored read failed. */
  failingSources: number;
}

export async function loadSourceReadinessFacts(userId: string): Promise<SourceReadinessFacts> {
  const [mailbox, settings, calendars, rules, plugins] = await Promise.all([
    prisma.mailIntakeSource.findUnique({
      where: { userId },
      select: { enabled: true, authservId: true, lastError: true },
    }),
    prisma.userSettings.findUnique({
      where: { userId },
      select: { tripSuggestionsEnabled: true, tripSuggestionPurposes: true },
    }),
    prisma.calendarSource.findMany({
      where: { userId, enabled: true },
      select: { lastStatus: true },
    }),
    prisma.calendarRule.count({ where: applicableCalendarRules(userId) }),
    prisma.suggestionPlugin.findMany({
      where: { userId, enabled: true },
      select: { lastOutcome: true },
    }),
  ]);
  const purposes = readPurposes(settings?.tripSuggestionPurposes ?? null);
  const mailOn = mailbox?.enabled === true;
  const failing =
    calendars.filter((c) => calendarFailed(c.lastStatus)).length +
    plugins.filter((p) => pluginFailed(p.lastOutcome)).length +
    (mailOn && mailbox?.lastError ? 1 : 0);
  return {
    mailbox: mailbox
      ? {
          enabled: mailbox.enabled,
          hasAuthservId: Boolean(mailbox.authservId?.trim()),
          failing: Boolean(mailbox.lastError),
        }
      : null,
    tripSuggestions: {
      // No settings row: the column default, on.
      enabled: settings?.tripSuggestionsEnabled ?? true,
      purposesOff: !purposes.business.enabled && !purposes.private.enabled,
    },
    enabledCalendarSources: calendars.length,
    calendarRules: rules,
    enabledSources: calendars.length + plugins.length + (mailOn ? 1 : 0),
    failingSources: failing,
  };
}

type SourceCheckId =
  "user.mailAutoAttach" | "user.tripPurposes" | "user.calendarNoRule" | "user.sourcesFailing";

export const SOURCE_CHECK_IMPLS: Readonly<Record<SourceCheckId, CheckImpl>> = {
  "user.mailAutoAttach": {
    appliesWhen: ({ account }) => account.sources.mailbox?.enabled === true,
    evaluate: ({ account }) => ({
      status: account.sources.mailbox?.hasAuthservId ? "ready" : "needsAction",
      checkedAt: null,
    }),
  },
  "user.tripPurposes": {
    appliesWhen: ({ account }) => account.sources.tripSuggestions.enabled,
    evaluate: ({ account }) => ({
      status: account.sources.tripSuggestions.purposesOff ? "needsAction" : "ready",
      checkedAt: null,
    }),
  },
  "user.calendarNoRule": {
    appliesWhen: ({ account }) => account.sources.enabledCalendarSources > 0,
    evaluate: ({ account }) => ({
      status: account.sources.calendarRules > 0 ? "ready" : "needsAction",
      checkedAt: null,
    }),
  },
  "user.sourcesFailing": {
    appliesWhen: ({ account }) => account.sources.enabledSources > 0,
    evaluate: ({ account }) => ({
      status: account.sources.failingSources > 0 ? "needsAction" : "ready",
      checkedAt: null,
      count: account.sources.failingSources,
    }),
  },
};
