import { prisma } from "../../db";
import { localDay } from "../../shared/time/instant";
import logger from "../../utils/logger";
import { profileZoneOf } from "../../shared/time/profileZone";
import { listRules, ruleView, applyRules } from "../calendar/rules";
import { readCalendarDay, uidHash } from "../travtrack/visits/calendarMatch";
import { cityCellOf } from "../travtrack/months/cities";
import type { PurposeEvidence } from "./purposeGate";

/**
 * The account's business-backed visits (spec 2026-12-01, "Evidence rule"), from two sources:
 *
 * - **Plugin:** visit findings (`dawarich_stays`) a suggestion plugin answered with
 *   `purpose: business`. Pending, accepted and rejected findings all count: an accepted
 *   visit keeps its finding row and with it the provenance.
 * - **Calendar:** the account's calendar events themselves, read live for the candidates'
 *   window and matched by the BUSINESS rules. NOT a finding's stored copy: the
 *   `dawarich_stays_shrink_calendar` trigger (calendar_privacy, 2026-11-23) deliberately
 *   strips the rule and the suggested purpose from every finding that leaves the open
 *   states, so an accepted or rejected finding no longer says "business". The finding is
 *   read only for what the shrink keeps (the keyed UID hash) to borrow its town.
 *
 * An event without a business rule is no evidence. Entries imported with
 * `purpose = business` are not read at all (owner, 2026-12-01).
 *
 * No geocoder is asked. A visit's town is its place's city, else the city the TravTrack
 * city lookup already cached for its 0.01 degree cell, else unknown.
 */

const EVIDENCE_STATUSES = ["pending", "accepting", "accepted", "rejected"];
/** Newest first; a trip suggestion never reaches further back than this many findings. */
const MAX_ROWS = 2000;

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {};

/**
 * Which business source backs a finding's evidence, or null. Only a plugin answer counts
 * here: a finding's calendar copy is shrunk once it is answered, so calendar evidence is
 * read from the calendar (`calendarEvidence`).
 */
export function businessSourceOf(evidence: unknown): PurposeEvidence["source"] | null {
  const e = rec(evidence);
  if (e.suggestedPurpose !== "business") return null;
  const from = e.suggestedPurposeFrom;
  return typeof from === "string" && from.startsWith("plugin:") ? "plugin" : null;
}

/** The calendar keyword rule's visit type a finding carries, if any. */
export function visitTypeOf(evidence: unknown): string | null {
  const v = rec(rec(evidence).calendar).visitType;
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** The visit's local day; a zone the runtime does not know falls back to the UTC day. */
function dayOf(at: Date, zone: string): string {
  try {
    return localDay(at, zone);
  } catch (error) {
    logger.warn({ zone, error }, "purpose evidence: unknown zone on a visit finding, UTC day used");
    return at.toISOString().slice(0, 10);
  }
}

/** The days the candidates span (`YYYY-MM-DD`, inclusive); the calendar is read for these ±3 days. */
export interface EvidenceRange {
  fromDay: string;
  toDay: string;
}

const DAY_MS = 86_400_000;
/** Slack around the candidates' days: the gate's ±1 day plus a zone's offset. */
const READ_SLACK_DAYS = 3;

/** The business-rule calendar events of the range, read live (nothing is stored). */
async function calendarEvidence(
  userId: string,
  range: EvidenceRange
): Promise<(PurposeEvidence & { uidHash: string })[]> {
  const fromMs = Date.parse(`${range.fromDay}T00:00:00Z`) - READ_SLACK_DAYS * DAY_MS;
  const untilMs = Date.parse(`${range.toDay}T00:00:00Z`) + (READ_SLACK_DAYS + 1) * DAY_MS;
  if (!Number.isFinite(fromMs) || !Number.isFinite(untilMs)) return [];
  const rules = (await listRules(userId)).map(ruleView);
  if (!rules.some((r) => r.purpose === "business")) return [];
  const { zone } = await profileZoneOf(userId);
  const day = await readCalendarDay(userId, { fromMs, untilMs }, zone);
  if (day.failed > 0)
    logger.warn({ userId, failed: day.failed }, "purpose evidence: calendar source unreadable");
  return day.events.flatMap(({ sourceId, event }) => {
    const outcome = applyRules(rules, event, sourceId);
    if (outcome.purpose !== "business") return [];
    return [
      {
        day: event.allDay && event.startDay ? event.startDay : dayOf(new Date(event.startMs), zone),
        startMs: event.startMs,
        source: "calendar" as const,
        town: null,
        visitType: outcome.visitType ?? null,
        customer: outcome.name || null,
        uidHash: uidHash(userId, event.uid),
      },
    ];
  });
}

export async function loadPurposeEvidence(
  userId: string,
  range: EvidenceRange | null = null
): Promise<PurposeEvidence[]> {
  const calendar = range ? await calendarEvidence(userId, range) : [];
  const hashes = calendar.map((c) => c.uidHash);
  const rows = await prisma.dawarichStay.findMany({
    where: {
      userId,
      status: { in: EVIDENCE_STATUSES },
      OR: [
        { evidence: { path: ["suggestedPurpose"], equals: "business" } },
        ...hashes.map((h) => ({ evidence: { path: ["calendar", "uidHash"], equals: h } })),
      ],
    },
    orderBy: { startAt: "desc" },
    take: MAX_ROWS,
    select: {
      startAt: true,
      zone: true,
      lat: true,
      lon: true,
      name: true,
      evidence: true,
      place: { select: { city: true } },
    },
  });
  const cells = [...new Set(rows.map((r) => cityCellOf(r.lat, r.lon).cell))];
  const cached = cells.length
    ? await prisma.geoCityCache.findMany({
        where: { cell: { in: cells } },
        select: { cell: true, name: true },
      })
    : [];
  const cityByCell = new Map(cached.map((c) => [c.cell, c.name]));
  const townOf = (r: (typeof rows)[number]) =>
    r.place?.city?.trim() || cityByCell.get(cityCellOf(r.lat, r.lon).cell) || null;
  const nameOf = (r: (typeof rows)[number]) => (r.name && r.name !== "—" ? r.name : null);

  const plugin: PurposeEvidence[] = rows.flatMap((r) =>
    businessSourceOf(r.evidence) === "plugin"
      ? [
          {
            day: dayOf(r.startAt, r.zone),
            startMs: r.startAt.getTime(),
            source: "plugin" as const,
            town: townOf(r),
            visitType: visitTypeOf(r.evidence),
            customer: nameOf(r),
          },
        ]
      : []
  );
  // The finding's keyed UID hash survives the privacy shrink: it lends the event its town.
  const byHash = new Map(
    rows.flatMap((r) => {
      const h = rec(rec(r.evidence).calendar).uidHash;
      return typeof h === "string" ? [[h, r] as const] : [];
    })
  );
  const fromCalendar: PurposeEvidence[] = calendar.map(({ uidHash: h, ...ev }) => {
    const stay = byHash.get(h);
    return stay ? { ...ev, town: townOf(stay), customer: nameOf(stay) ?? ev.customer } : ev;
  });
  return [...fromCalendar, ...plugin];
}

/**
 * Whether the account can back a business trip at all (spec 2026-12-01, "Defaults"): an
 * enabled calendar source under a business rule, or an enabled suggestion plugin. The
 * settings row offers the business switch with what is missing named.
 */
export async function workSetupOf(
  userId: string
): Promise<{ calendarBusinessRule: boolean; plugin: boolean }> {
  const [rule, plugin] = await Promise.all([
    prisma.calendarRule.findFirst({
      where: {
        userId,
        purpose: "business",
        // A keyword rule may name no source (any calendar); then any enabled source serves.
        OR: [
          { source: { enabled: true } },
          { sourceId: null, user: { calendarSources: { some: { enabled: true } } } },
        ],
      },
      select: { id: true },
    }),
    prisma.suggestionPlugin.findFirst({ where: { userId, enabled: true }, select: { id: true } }),
  ]);
  return { calendarBusinessRule: rule !== null, plugin: plugin !== null };
}
