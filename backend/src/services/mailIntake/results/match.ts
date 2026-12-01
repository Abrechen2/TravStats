/**
 * Which entry a mail belongs to, which it might belong to, and which trips it would fit — the
 * matching the phone must not do itself (spec 2026-11-30-mail-import-results).
 *
 * - `existingEntry`: the booking reference the parser read equals an entry's (normalised as
 *   `bookingLookup`). `exact` adds the second half of the auto-attach rule: the entry's local
 *   start day is the booking's start day.
 * - `candidates`: no reference match, but entries of the same kind on the booking's start day
 *   (and for a flight the same number, for a stay the same house, named as the reason).
 */
import { prisma } from "../../../db";
import { localDay } from "../../../shared/time/instant";
import { fromDbDate } from "../../../shared/time/localDate";
import type { EntryType } from "../../documents/documentFormats";
import { findBookingByReference, normalizeReference } from "../classify/bookingLookup";
import type { Extracted } from "./extract";

export interface EntryHit {
  type: EntryType;
  id: string;
  parentId?: string;
  label: string | null;
}

export interface CandidateHit extends EntryHit {
  reason:
    | "same_day"
    | "same_flight_number"
    | "same_lodging"
    | "same_route"
    // The reference names this entry, but the mail's dates cannot be a change of it
    // (`datePlausibility.ts`): offered for the user to judge, never applied.
    | "dates_far"
    | "dates_implausible";
}

export interface TripHit {
  id: string;
  name: string;
  reason: "dates_inside" | "dates_overlap" | "dates_adjacent";
}

/** The entry type a parsed kind becomes; package and place have none here. */
export const KIND_ENTRY_TYPE: Readonly<Record<string, EntryType>> = {
  flight: "flight",
  lodging: "lodgingStay",
  cruise: "cruise",
  rail: "railJourney",
  rental: "rentalBooking",
  bus: "busJourney",
  ferry: "ferryJourney",
};

const DAY_MS = 86_400_000;
const ADJACENT_DAYS = 2;

interface EntryFacts extends EntryHit {
  startDay: string | null;
  number?: string | null;
}

const dayOrNull = (utc: Date | null, zone: string | null | undefined): string | null => {
  if (!utc) return null;
  try {
    return zone ? localDay(utc, zone) : utc.toISOString().slice(0, 10);
  } catch {
    return utc.toISOString().slice(0, 10);
  }
};

const dbDay = (value: Date | null): string | null => {
  if (!value) return null;
  try {
    return fromDbDate(value);
  } catch {
    return value.toISOString().slice(0, 10);
  }
};

const arrow = (a: string | null, b: string | null) => [a, b].filter(Boolean).join(" → ") || null;

/** One reader per entry type: the label a result shows and the local day it starts. */
const FACTS: Record<string, (userId: string, ids: string[]) => Promise<EntryFacts[]>> = {
  flight: async (userId, ids) =>
    (
      await prisma.flight.findMany({
        where: { userId, id: { in: ids } },
        select: {
          id: true,
          flightNumber: true,
          depIata: true,
          arrIata: true,
          departureTime: true,
          depTimezone: true,
        },
      })
    ).map((f) => ({
      type: "flight" as const,
      id: f.id,
      label: [f.flightNumber, arrow(f.depIata, f.arrIata)].filter(Boolean).join(" ") || null,
      startDay: dayOrNull(f.departureTime, f.depTimezone),
      number: f.flightNumber,
    })),
  lodgingStay: async (userId, ids) =>
    (
      await prisma.lodgingStay.findMany({
        where: { userId, id: { in: ids } },
        select: {
          id: true,
          lodgingId: true,
          checkInDate: true,
          lodging: { select: { name: true } },
        },
      })
    ).map((s) => ({
      type: "lodgingStay" as const,
      id: s.id,
      parentId: s.lodgingId,
      label: s.lodging.name,
      startDay: dbDay(s.checkInDate),
    })),
  cruise: async (userId, ids) =>
    (
      await prisma.cruise.findMany({
        where: { userId, id: { in: ids } },
        select: { id: true, routeName: true, startDate: true },
      })
    ).map((c) => ({
      type: "cruise" as const,
      id: c.id,
      label: c.routeName,
      startDay: dayOrNull(c.startDate, null),
    })),
  railJourney: async (userId, ids) =>
    (
      await prisma.railJourney.findMany({
        where: { userId, id: { in: ids } },
        select: {
          id: true,
          depStationName: true,
          arrStationName: true,
          departureTime: true,
          depTimezone: true,
        },
      })
    ).map((r) => ({
      type: "railJourney" as const,
      id: r.id,
      label: arrow(r.depStationName, r.arrStationName),
      startDay: dayOrNull(r.departureTime, r.depTimezone),
    })),
  rentalBooking: async (userId, ids) =>
    (
      await prisma.rentalBooking.findMany({
        where: { userId, id: { in: ids } },
        select: { id: true, pickupStationName: true, pickupTime: true, pickupTimezone: true },
      })
    ).map((r) => ({
      type: "rentalBooking" as const,
      id: r.id,
      label: r.pickupStationName,
      startDay: dayOrNull(r.pickupTime, r.pickupTimezone),
    })),
  busJourney: async (userId, ids) =>
    (
      await prisma.busJourney.findMany({
        where: { userId, id: { in: ids } },
        select: {
          id: true,
          depStationName: true,
          arrStationName: true,
          departureTime: true,
          depTimezone: true,
        },
      })
    ).map((r) => ({
      type: "busJourney" as const,
      id: r.id,
      label: arrow(r.depStationName, r.arrStationName),
      startDay: dayOrNull(r.departureTime, r.depTimezone),
    })),
  ferryJourney: async (userId, ids) =>
    (
      await prisma.ferryJourney.findMany({
        where: { userId, id: { in: ids } },
        select: {
          id: true,
          depStationName: true,
          arrStationName: true,
          departureTime: true,
          depTimezone: true,
        },
      })
    ).map((r) => ({
      type: "ferryJourney" as const,
      id: r.id,
      label: arrow(r.depStationName, r.arrStationName),
      startDay: dayOrNull(r.departureTime, r.depTimezone),
    })),
};

export async function entryFacts(
  userId: string,
  type: string,
  id: string
): Promise<EntryFacts | null> {
  const reader = FACTS[type];
  if (!reader) return null;
  const [facts] = await reader(userId, [id]);
  return facts ?? null;
}

export interface ExistingMatch {
  entry: EntryHit;
  /** Reference AND start day agree: the only match auto-attach may act on. */
  exact: boolean;
  /** The entry's local start day, for the plausibility check of a change. */
  startDay: string | null;
}

/** The entry whose booking reference the mail names, if any. */
export async function findExisting(
  userId: string,
  facts: Extracted
): Promise<ExistingMatch | null> {
  const wanted = facts.kind ? KIND_ENTRY_TYPE[facts.kind] : undefined;
  if (facts.bookingReference && normalizeReference(facts.bookingReference).length >= 5) {
    const hit = await findBookingByReference(userId, [facts.bookingReference]);
    // A reference that names an entry of another kind (a hotel PNR that is also a flight's)
    // is not this booking.
    if (hit && (!wanted || hit.type === wanted)) {
      const found = await entryFacts(userId, hit.type, hit.id);
      if (found) {
        const { startDay, number: _number, ...entry } = found;
        return { entry, exact: !!facts.startDate && startDay === facts.startDate, startDay };
      }
    }
  }
  return facts.kind === "ferry" ? findFerryByRoute(userId, facts) : null;
}

/** The first place name of a station label: "Bari – Fährterminal" and "Bari" are one place. */
const placeKey = (value: string | null | undefined) =>
  (value ?? "")
    .split(/\s[–-]\s|,/)[0]
    .trim()
    .toLowerCase();

/**
 * A crossing is often stored under the agent's reference (Direct Ferries `DFP…`) while the
 * operator's mail names its own number: the same crossing is then found by route and day. Never
 * `exact` — only a reference match may file a document without asking.
 */
async function findFerryByRoute(userId: string, facts: Extracted): Promise<ExistingMatch | null> {
  if (!facts.startDate || !facts.label) return null;
  const [dep, arr] = facts.label.split(" → ").map(placeKey);
  if (!dep || !arr) return null;
  const rows = await FACTS.ferryJourney(
    userId,
    await idsAround(userId, "ferryJourney", facts.startDate)
  );
  const hit = rows.find((r) => {
    if (r.startDay !== facts.startDate) return false;
    const [d, a] = (r.label ?? "").split(" → ").map(placeKey);
    return d === dep && a === arr;
  });
  if (!hit) return null;
  const { startDay, number: _number, ...entry } = hit;
  return { entry, exact: false, startDay };
}

/** Same-kind entries on the booking's start day, each with the reason it is offered. */
export async function findCandidates(userId: string, facts: Extracted): Promise<CandidateHit[]> {
  const type = facts.kind ? KIND_ENTRY_TYPE[facts.kind] : undefined;
  if (!type || !facts.startDate) return [];
  const ids = await idsAround(userId, type, facts.startDate);
  if (ids.length === 0) return [];
  const rows = (await FACTS[type](userId, ids)).filter((e) => e.startDay === facts.startDate);
  const key = (value: string | null | undefined) => (value ?? "").replace(/\s+/g, "").toUpperCase();
  return rows.slice(0, 10).map(({ startDay: _s, number, ...entry }) => {
    let reason: CandidateHit["reason"] = "same_day";
    if (type === "flight" && facts.flightNumber && key(number) === key(facts.flightNumber)) {
      reason = "same_flight_number";
    } else if (type === "lodgingStay" && facts.label && key(entry.label) === key(facts.label)) {
      reason = "same_lodging";
    } else if (facts.label && entry.label && key(entry.label).includes(key(facts.label))) {
      reason = "same_route";
    }
    return { ...entry, reason };
  });
}

/** Ids of one type whose start lies within a day either side of `day` (zones are applied after). */
async function idsAround(userId: string, type: EntryType, day: string): Promise<string[]> {
  const at = Date.parse(`${day}T00:00:00.000Z`);
  const range = { gte: new Date(at - DAY_MS), lt: new Date(at + 2 * DAY_MS) };
  const select = { id: true } as const;
  const take = 50;
  switch (type) {
    case "flight":
      return ids(prisma.flight.findMany({ where: { userId, departureTime: range }, select, take }));
    case "lodgingStay":
      return ids(
        prisma.lodgingStay.findMany({ where: { userId, checkInDate: range }, select, take })
      );
    case "cruise":
      return ids(prisma.cruise.findMany({ where: { userId, startDate: range }, select, take }));
    case "railJourney":
      return ids(
        prisma.railJourney.findMany({ where: { userId, departureTime: range }, select, take })
      );
    case "rentalBooking":
      return ids(
        prisma.rentalBooking.findMany({ where: { userId, pickupTime: range }, select, take })
      );
    case "busJourney":
      return ids(
        prisma.busJourney.findMany({ where: { userId, departureTime: range }, select, take })
      );
    case "ferryJourney":
      return ids(
        prisma.ferryJourney.findMany({ where: { userId, departureTime: range }, select, take })
      );
    default:
      return [];
  }
}

const ids = async (rows: Promise<Array<{ id: string }>>) => (await rows).map((r) => r.id);

/** The account's trips the booking falls into, touches, or sits next to. */
export async function suggestTrips(userId: string, facts: Extracted): Promise<TripHit[]> {
  if (!facts.startDate) return [];
  const start = Date.parse(`${facts.startDate}T00:00:00.000Z`);
  const end = Date.parse(`${facts.endDate ?? facts.startDate}T00:00:00.000Z`);
  const slack = ADJACENT_DAYS * DAY_MS;
  const trips = await prisma.trip.findMany({
    where: {
      userId,
      startDate: { not: null, lte: new Date(end + slack + DAY_MS) },
      endDate: { not: null, gte: new Date(start - slack) },
    },
    select: { id: true, name: true, startDate: true, endDate: true },
    orderBy: { startDate: "asc" },
    take: 5,
  });
  return trips.map((t) => {
    const from = Date.parse(`${t.startDate!.toISOString().slice(0, 10)}T00:00:00.000Z`);
    const to = Date.parse(`${t.endDate!.toISOString().slice(0, 10)}T00:00:00.000Z`);
    let reason: TripHit["reason"] = "dates_adjacent";
    if (start >= from && end <= to) reason = "dates_inside";
    else if (start <= to && end >= from) reason = "dates_overlap";
    return { id: t.id, name: t.name, reason };
  });
}
