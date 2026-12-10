import { prisma } from "../../../db";
import { AppError } from "../../../middleware/errorHandler";
import { haversineKm } from "../../../shared/geo/haversine";

/**
 * "Kunde wählen" (owner decision 2026-12-09): a search over the customers the SERVER ALREADY
 * HOLDS, for a stay the owner names himself. Three sources, each read from our own database:
 * accepted suggestion-plugin places (`Place.externalRef = plugin:<pluginId>:<ref>`) and the
 * plugin candidates stored on the stay, calendar events kept in stay evidence, and mail intake
 * headers. Nothing here calls a plugin, a calendar, a mailbox or a geocoder, and the stay's
 * position is only compared in this process — it never leaves it.
 */

export type CustomerSource = "plugin" | "calendar" | "mail";
export type CustomerWhyCode = "candidate" | "name" | "address" | "distance" | "sameDay";

export interface CustomerHit {
  /** Stable within one answer; the client keys its list on it. */
  key: string;
  name: string;
  address: string | null;
  source: CustomerSource;
  /** The plugin's name, the calendar's label or the sender's domain; null when unknown. */
  sourceName: string | null;
  why: { code: CustomerWhyCode; distanceM: number | null };
  lat: number | null;
  lon: number | null;
  /** A plugin customer that is already a place of the account: picking it files the stay there. */
  placeId: string | null;
  /** A plugin candidate stored on the stay: the accept keeps the plugin reference. */
  pluginRef: { pluginId: string; externalRef: string } | null;
  purpose: "private" | "business" | null;
}

export interface CustomerSearchResult {
  hits: CustomerHit[];
  truncated: boolean;
}

export const CUSTOMER_HIT_CAP = 30;
/** Without a query only what is near the stay or on its day is offered. */
export const CUSTOMER_NEAR_M = 500;
const DAY_SLACK_MS = 12 * 3_600_000;
const PLACE_SCAN_CAP = 500;
const STAY_SCAN_CAP = 1000;
const MAIL_SCAN_CAP = 100;
const PLUGIN_REF = /^plugin:([0-9a-f-]{36}):(.+)$/;
const SCORE: Record<CustomerWhyCode, number> = {
  candidate: 100,
  name: 80,
  address: 60,
  distance: 50,
  sameDay: 40,
};

interface StayFrame {
  id: string;
  lat: number;
  lon: number;
  startMs: number;
  endMs: number;
  evidence: Record<string, unknown>;
}

const str = (v: unknown, max = 200): string | null =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const objectOf = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

function distanceTo(stay: StayFrame | null, lat: number | null, lon: number | null) {
  if (!stay || lat === null || lon === null) return null;
  return Math.round(haversineKm({ lat: stay.lat, lon: stay.lon }, { lat, lon }) * 1000);
}

function textMatch(q: string, name: string | null, address: string | null): CustomerWhyCode | null {
  if (name?.toLowerCase().includes(q)) return "name";
  if (address?.toLowerCase().includes(q)) return "address";
  return null;
}

/** Why a hit belongs, or null when it does not. The query decides first, nearness otherwise. */
function reasonFor(
  q: string,
  fields: { name: string | null; address: string | null; distanceM: number | null; day: boolean }
): CustomerWhyCode | null {
  if (q) return textMatch(q, fields.name, fields.address);
  if (fields.distanceM !== null && fields.distanceM <= CUSTOMER_NEAR_M) return "distance";
  return fields.day ? "sameDay" : null;
}

async function pluginHits(
  userId: string,
  q: string,
  stay: StayFrame | null
): Promise<{ hits: CustomerHit[]; capped: boolean }> {
  const plugins = await prisma.suggestionPlugin.findMany({
    where: { userId },
    select: { id: true, name: true },
  });
  const names = new Map(plugins.map((p) => [p.id, p.name]));
  const hits: CustomerHit[] = [];
  // The stay's own candidates: asked before, stored with the finding.
  const stored = stay?.evidence.plugins;
  for (const raw of Array.isArray(stored) ? stored : []) {
    const c = objectOf(raw);
    const name = str(c.name);
    const pluginId = str(c.pluginId);
    const externalRef = str(c.externalRef);
    if (!name || !pluginId) continue;
    const address = str(c.address);
    if (q && !textMatch(q, name, address)) continue;
    const lat = num(c.lat);
    const lon = num(c.lon);
    hits.push({
      key: `candidate:${pluginId}:${externalRef ?? name}`,
      name,
      address,
      source: "plugin",
      sourceName: str(c.pluginName) ?? names.get(pluginId) ?? null,
      why: { code: "candidate", distanceM: num(c.distanceM) ?? distanceTo(stay, lat, lon) },
      lat,
      lon,
      placeId: null,
      pluginRef: externalRef ? { pluginId, externalRef } : null,
      purpose: c.purpose === "private" || c.purpose === "business" ? c.purpose : null,
    });
  }
  const places = await prisma.place.findMany({
    where: {
      userId,
      externalRef: { startsWith: "plugin:" },
      // Without a query the cap must cut by nearness, not by name: only the box around the stay.
      ...(!q && stay ? nearBox(stay) : {}),
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: "insensitive" } },
              { address: { contains: q, mode: "insensitive" } },
            ],
          }
        : {}),
    },
    select: { id: true, name: true, address: true, lat: true, lon: true, externalRef: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: PLACE_SCAN_CAP,
  });
  for (const p of places) {
    const ref = PLUGIN_REF.exec(p.externalRef ?? "");
    if (!ref) continue;
    const distanceM = distanceTo(stay, p.lat, p.lon);
    const code = reasonFor(q, { name: p.name, address: p.address, distanceM, day: false });
    if (!code) continue;
    hits.push({
      key: `place:${p.id}`,
      name: p.name,
      address: p.address,
      source: "plugin",
      sourceName: names.get(ref[1]) ?? null,
      why: { code, distanceM },
      lat: p.lat,
      lon: p.lon,
      placeId: p.id,
      pluginRef: null,
      purpose: null,
    });
  }
  return { hits, capped: places.length >= PLACE_SCAN_CAP };
}

/** A latitude/longitude box that contains the CUSTOMER_NEAR_M circle around the stay. */
function nearBox(stay: StayFrame) {
  const dLat = (CUSTOMER_NEAR_M / 1000 / 111) * 1.05;
  const cos = Math.max(Math.cos((stay.lat * Math.PI) / 180), 0.01);
  const dLon = dLat / cos;
  return {
    lat: { gte: stay.lat - dLat, lte: stay.lat + dLat },
    lon: { gte: stay.lon - dLon, lte: stay.lon + dLon },
  };
}

function calendarHits(q: string, stay: StayFrame | null, rows: StayRow[]): CustomerHit[] {
  const seen = new Set<string>();
  const hits: CustomerHit[] = [];
  for (const row of rows) {
    const cal = objectOf(objectOf(row.evidence).calendar);
    const title = str(cal.title);
    if (!title) continue;
    const dedup = str(cal.uidHash) ?? `${title}:${str(cal.start) ?? ""}`;
    if (seen.has(dedup)) continue;
    seen.add(dedup);
    const location = str(cal.location);
    const geo = objectOf(cal.geocoded);
    const lat = num(geo.lat);
    const lon = num(geo.lon);
    const distanceM = distanceTo(stay, lat, lon);
    const startMs = Date.parse(str(cal.start) ?? "");
    const endMs = Date.parse(str(cal.end) ?? "");
    const day =
      !!stay &&
      Number.isFinite(startMs) &&
      Number.isFinite(endMs) &&
      startMs <= stay.endMs + DAY_SLACK_MS &&
      endMs >= stay.startMs - DAY_SLACK_MS;
    const code = reasonFor(q, { name: title, address: location, distanceM, day });
    if (!code) continue;
    hits.push({
      key: `calendar:${dedup}`,
      name: title,
      address: location,
      source: "calendar",
      sourceName: str(cal.sourceLabel, 100),
      why: { code, distanceM },
      lat,
      lon,
      placeId: null,
      pluginRef: null,
      purpose: null,
    });
  }
  return hits;
}

async function mailHits(userId: string, q: string, stay: StayFrame | null): Promise<CustomerHit[]> {
  if (!q && !stay) return [];
  const rows = await prisma.mailIntakeMessage.findMany({
    where: {
      userId,
      subject: { not: null },
      ...(q
        ? {
            OR: [
              { subject: { contains: q, mode: "insensitive" } },
              { fromAddress: { contains: q, mode: "insensitive" } },
            ],
          }
        : {
            receivedAt: {
              gte: new Date(stay!.startMs - DAY_SLACK_MS),
              lte: new Date(stay!.endMs + DAY_SLACK_MS),
            },
          }),
    },
    select: { id: true, subject: true, fromAddress: true },
    orderBy: [{ receivedAt: { sort: "desc", nulls: "last" } }, { id: "asc" }],
    take: MAIL_SCAN_CAP,
  });
  const hits: CustomerHit[] = [];
  for (const m of rows) {
    const name = str(m.subject);
    if (!name) continue;
    const domain = m.fromAddress?.split("@")[1]?.toLowerCase() ?? null;
    hits.push({
      key: `mail:${m.id}`,
      name,
      address: null,
      source: "mail",
      sourceName: domain,
      why: {
        code: q ? (textMatch(q, name, null) ?? "address") : "sameDay",
        distanceM: null,
      },
      lat: null,
      lon: null,
      placeId: null,
      pluginRef: null,
      purpose: null,
    });
  }
  return hits;
}

interface StayRow {
  id: string;
  evidence: unknown;
}

/** Search the account's own customers; `stayId` adds nearness, same-day and the stay's candidates. */
export async function searchCustomers(
  userId: string,
  input: { q?: string; stayId?: string }
): Promise<CustomerSearchResult> {
  const q = (input.q ?? "").trim().toLowerCase();
  let stay: StayFrame | null = null;
  if (input.stayId) {
    const row = await prisma.dawarichStay.findFirst({
      where: { id: input.stayId, userId },
      select: { id: true, lat: true, lon: true, startAt: true, endAt: true, evidence: true },
    });
    if (!row) throw new AppError("Stay not found", 404);
    stay = {
      id: row.id,
      lat: row.lat,
      lon: row.lon,
      startMs: row.startAt.getTime(),
      endMs: row.endAt.getTime(),
      evidence: objectOf(row.evidence),
    };
  }
  const scanned: StayRow[] = await prisma.dawarichStay.findMany({
    where: { userId },
    select: { id: true, evidence: true },
    orderBy: [{ startAt: "desc" }, { id: "asc" }],
    take: STAY_SCAN_CAP + 1,
  });
  // One row over the cap: older stays were not read, which the answer must say (never a silent miss).
  const recent = scanned.slice(0, STAY_SCAN_CAP);
  const [plugin, mail] = await Promise.all([
    pluginHits(userId, q, stay),
    mailHits(userId, q, stay),
  ]);
  const calendar = calendarHits(
    q,
    stay,
    stay ? [{ id: stay.id, evidence: stay.evidence }, ...recent] : recent
  );
  const all = [...plugin.hits, ...calendar, ...mail].sort(
    (a, b) =>
      SCORE[b.why.code] - SCORE[a.why.code] ||
      (a.why.distanceM ?? Infinity) - (b.why.distanceM ?? Infinity) ||
      a.name.localeCompare(b.name) ||
      a.key.localeCompare(b.key)
  );
  return {
    hits: all.slice(0, CUSTOMER_HIT_CAP),
    truncated: all.length > CUSTOMER_HIT_CAP || plugin.capped || scanned.length > STAY_SCAN_CAP,
  };
}
