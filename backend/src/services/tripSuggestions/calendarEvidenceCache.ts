import { profileZoneOf } from "../../shared/time/profileZone";
import { localDay } from "../../shared/time/instant";
import logger from "../../utils/logger";
import { prisma } from "../../db";
import { applyRules, listRules, ruleView } from "../calendar/rules";
import { readCalendarDay, uidHash } from "../travtrack/visits/calendarMatch";
import { addDays, daysBetween } from "./time";
import type { PurposeEvidence } from "./purposeGate";

/**
 * The business calendar evidence, kept in a small bounded in-memory cache so that opening the
 * inbox never waits for a CalDAV read (owner: nothing waits for a page open). The request path
 * only READS the cache; a miss or a stale entry starts a single-flight background refresh and
 * the answer is "unknown" until it lands. The derived business days feed the purpose gate; beside
 * them the cache keeps each business event's title, calendar name and times (no location, no
 * description) for the card's calendar strip (owner 2026-12-05). Those stay in this process's
 * memory: they go to the account's own client only, never into a log, a plugin call or the DB.
 */

export type CalendarEvidenceEvent = PurposeEvidence & { uidHash: string };
export type CalendarUnavailableReason = "pending" | "readFailed";
/** One business event as the calendar strip shows it; the title never leaves the owner's view. */
export interface CalendarDisplayEvent {
  /** The local days the event touches (capped like the evidence). */
  days: string[];
  title: string;
  /** The collection's name (CalDAV) or the source's label (ICS feed). */
  calendar: string;
  allDay: boolean;
  startMs: number;
  endMs: number;
}
export interface CalendarEvidenceRange {
  fromDay: string;
  toDay: string;
}
export interface CalendarEvidenceRead {
  events: CalendarEvidenceEvent[];
  /** Null: the calendar answered (or nothing applies). Else the evidence is UNKNOWN, not none. */
  unavailable: CalendarUnavailableReason | null;
}

export const CACHE_TTL_MS = 10 * 60_000;
export const MAX_CACHED_USERS = 50;
/** An event stretching further than this counts for its first days only. */
export const MAX_EVENT_DAYS = 31;
const READ_SLACK_DAYS = 3;
const DAY_MS = 86_400_000;

interface Entry {
  range: CalendarEvidenceRange;
  events: CalendarEvidenceEvent[];
  display: CalendarDisplayEvent[];
  failed: boolean;
  at: number;
}
const entries = new Map<string, Entry>();
const inFlight = new Map<string, Promise<void>>();
/** Bumped by every invalidation: a refresh that started before it does not store its result. */
const generations = new Map<string, number>();

export const clearCalendarEvidenceCache = (): void => {
  entries.clear();
  inFlight.clear();
  generations.clear();
};

/**
 * Drops the account's cached evidence after a calendar source or rule changed, so a deleted
 * calendar's or an old rule's business days do not keep feeding suggestions until the TTL ends.
 * A refresh still running read the old settings: it lands without being stored.
 */
export function invalidateCalendarEvidence(userId: string): void {
  generations.set(userId, (generations.get(userId) ?? 0) + 1);
  entries.delete(userId);
  inFlight.delete(userId);
}

function dayOf(at: Date, zone: string): string {
  try {
    return localDay(at, zone);
  } catch (error) {
    logger.warn({ zone, error }, "calendar evidence: unknown zone, UTC day used");
    return at.toISOString().slice(0, 10);
  }
}

/** Every local day an event touches (all-day: end exclusive), capped. */
export function eventDays(
  e: {
    allDay: boolean;
    startDay: string | null;
    endDay: string | null;
    startMs: number;
    endMs: number;
  },
  zone: string
): string[] {
  const first = e.allDay && e.startDay ? e.startDay : dayOf(new Date(e.startMs), zone);
  const lastExclusive =
    e.allDay && e.endDay
      ? e.endDay
      : addDays(dayOf(new Date(Math.max(e.startMs, e.endMs - 1)), zone), 1);
  const days = daysBetween(first, lastExclusive);
  return (days.length ? days : [first]).slice(0, MAX_EVENT_DAYS);
}

async function refresh(userId: string, range: CalendarEvidenceRange): Promise<void> {
  const generation = generations.get(userId) ?? 0;
  const fromMs = Date.parse(`${range.fromDay}T00:00:00Z`) - READ_SLACK_DAYS * DAY_MS;
  const untilMs = Date.parse(`${range.toDay}T00:00:00Z`) + (READ_SLACK_DAYS + 1) * DAY_MS;
  let entry: Entry;
  try {
    const rules = (await listRules(userId)).map(ruleView);
    const { zone } = await profileZoneOf(userId);
    const day = await readCalendarDay(userId, { fromMs, untilMs }, zone);
    const display: CalendarDisplayEvent[] = [];
    const events = day.events.flatMap(({ sourceId, sourceLabel, event }) => {
      const outcome = applyRules(rules, event, sourceId);
      if (outcome.purpose !== "business") return [];
      const hash = uidHash(userId, event.uid);
      const days = eventDays(event, zone);
      display.push({
        days,
        title: event.title,
        calendar: event.collection?.name ?? sourceLabel,
        allDay: event.allDay,
        startMs: event.startMs,
        endMs: event.endMs,
      });
      return days.map((d) => ({
        day: d,
        startMs: event.startMs,
        source: "calendar" as const,
        town: null,
        visitType: outcome.visitType ?? null,
        customer: outcome.name || null,
        eventId: hash,
        uidHash: hash,
      }));
    });
    if (day.failed > 0)
      logger.warn({ userId, failed: day.failed }, "calendar evidence: source unreadable");
    entry = { range, events, display, failed: day.failed > 0, at: Date.now() };
  } catch (error) {
    logger.warn({ userId, error }, "calendar evidence: refresh failed");
    entry = { range, events: [], display: [], failed: true, at: Date.now() };
  }
  if ((generations.get(userId) ?? 0) !== generation) return;
  if (entries.size >= MAX_CACHED_USERS && !entries.has(userId)) {
    const oldest = entries.keys().next().value;
    if (oldest !== undefined) entries.delete(oldest);
  }
  entries.delete(userId);
  entries.set(userId, entry);
}

function covers(have: CalendarEvidenceRange, want: CalendarEvidenceRange): boolean {
  return have.fromDay <= want.fromDay && have.toDay >= want.toDay;
}

/** Starts the refresh unless one runs; never awaited by a request. */
export function startRefresh(userId: string, range: CalendarEvidenceRange): Promise<void> {
  const running = inFlight.get(userId);
  if (running) return running;
  const prior = entries.get(userId)?.range;
  const union = prior
    ? {
        fromDay: prior.fromDay < range.fromDay ? prior.fromDay : range.fromDay,
        toDay: prior.toDay > range.toDay ? prior.toDay : range.toDay,
      }
    : range;
  const p: Promise<void> = refresh(userId, union).finally(() => {
    // An invalidation may have replaced this refresh with a newer one meanwhile.
    if (inFlight.get(userId) === p) inFlight.delete(userId);
  });
  inFlight.set(userId, p);
  return p;
}

/** Whether the account has a business rule over an enabled source at all. */
async function applies(userId: string): Promise<boolean> {
  const [sources, rules] = await Promise.all([
    prisma.calendarSource.count({ where: { userId, enabled: true } }),
    prisma.calendarRule.count({ where: { userId, purpose: "business" } }),
  ]);
  return sources > 0 && rules > 0;
}

/**
 * The cached business calendar evidence for the range. NEVER reads the calendar itself:
 * a missing or stale entry triggers a background refresh. `unavailable` names why the
 * evidence is unknown; stale events are still served while a refresh runs.
 */
export async function readCalendarEvidence(
  userId: string,
  range: CalendarEvidenceRange | null
): Promise<CalendarEvidenceRead> {
  if (!range || !(await applies(userId))) return { events: [], unavailable: null };
  const entry = entries.get(userId);
  const fresh = entry && Date.now() - entry.at < CACHE_TTL_MS && covers(entry.range, range);
  if (!fresh) void startRefresh(userId, range);
  if (!entry || !covers(entry.range, range)) {
    return { events: [], unavailable: entry?.failed ? "readFailed" : "pending" };
  }
  return { events: entry.events, unavailable: entry.failed ? "readFailed" : null };
}

/**
 * The cached business events for the calendar strip, or null when the cache does not (yet) cover
 * the range. Reads nothing and starts nothing: the list request has already started the refresh.
 */
export function readCalendarDisplay(
  userId: string,
  range: CalendarEvidenceRange
): CalendarDisplayEvent[] | null {
  const entry = entries.get(userId);
  if (!entry || entry.failed || !covers(entry.range, range)) return null;
  return entry.display;
}

/** The cache's verdict without reading anything: why the evidence is unknown, or null. */
export async function calendarUnavailableOf(
  userId: string
): Promise<CalendarUnavailableReason | null> {
  if (!(await applies(userId))) return null;
  const entry = entries.get(userId);
  if (!entry) return "pending";
  return entry.failed ? "readFailed" : null;
}

/** Resolves when the account's running background refresh (if any) has landed. */
export async function settleCalendarRefresh(userId: string): Promise<void> {
  await inFlight.get(userId);
}
