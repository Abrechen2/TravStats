import { prisma } from "../../db";
import { localDay } from "../../shared/time/instant";
import logger from "../../utils/logger";
import { cityCellOf } from "../travtrack/months/cities";
import type { PurposeEvidence } from "./purposeGate";

/**
 * The account's business-backed visits (spec 2026-12-01, "Evidence rule"): visit
 * findings (`dawarich_stays`, TravTrack or Dawarich) a calendar event under a
 * BUSINESS rule matched, or a plugin answered with `purpose: business`. Pending,
 * accepted and rejected findings all count — an accepted visit keeps its finding
 * row and with it the provenance; a rejected one still says the event happened.
 *
 * An event without a rule is no evidence: the calendar match writes a purpose only
 * when a rule gave one (`withCalendar`), and a rule's purpose is the only business
 * signal read here. Entries imported with `purpose = business` are not read at all
 * (owner, 2026-12-01).
 *
 * Read only — no geocoder is asked. A visit's town is its place's city, else the
 * city the TravTrack city lookup already cached for its 0.01° cell, else unknown.
 */

const EVIDENCE_STATUSES = ["pending", "accepting", "accepted", "rejected"];
/** Newest first; a trip suggestion never reaches further back than this many findings. */
const MAX_ROWS = 2000;

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : {};

/** Which business source backs a finding's evidence, or null. */
export function businessSourceOf(evidence: unknown): PurposeEvidence["source"] | null {
  const e = rec(evidence);
  const rule = rec(rec(e.calendar).rule);
  if (rule.purpose === "business") return "calendar";
  if (e.suggestedPurpose !== "business") return null;
  const from = e.suggestedPurposeFrom;
  if (from === "calendar") return "calendar";
  if (typeof from === "string" && from.startsWith("plugin:")) return "plugin";
  return null;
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

export async function loadPurposeEvidence(userId: string): Promise<PurposeEvidence[]> {
  const rows = await prisma.dawarichStay.findMany({
    where: {
      userId,
      status: { in: EVIDENCE_STATUSES },
      OR: [
        { evidence: { path: ["suggestedPurpose"], equals: "business" } },
        { evidence: { path: ["calendar", "rule", "purpose"], equals: "business" } },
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
  const backed = rows.flatMap((r) => {
    const source = businessSourceOf(r.evidence);
    return source ? [{ ...r, source }] : [];
  });
  const cells = [...new Set(backed.map((r) => cityCellOf(r.lat, r.lon).cell))];
  const cached = cells.length
    ? await prisma.geoCityCache.findMany({
        where: { cell: { in: cells } },
        select: { cell: true, name: true },
      })
    : [];
  const cityByCell = new Map(cached.map((c) => [c.cell, c.name]));
  return backed.map((r) => ({
    day: dayOf(r.startAt, r.zone),
    startMs: r.startAt.getTime(),
    source: r.source,
    town: r.place?.city?.trim() || cityByCell.get(cityCellOf(r.lat, r.lon).cell) || null,
    visitType: visitTypeOf(r.evidence),
    customer: r.name && r.name !== "—" ? r.name : null,
  }));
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
