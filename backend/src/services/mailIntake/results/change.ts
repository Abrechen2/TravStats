/**
 * What a change or cancellation mail would do to the entry it belongs to: the fields with
 * their stored and their mailed value, and one language-neutral line of values. The client
 * words the intent; the server never writes prose here.
 */
import { prisma } from "../../../db";
import { toLocal } from "../../../shared/time/instant";
import { fromDbDate } from "../../../shared/time/localDate";
import type { ChangeView, EntryRefView } from "./view";

type Field = ChangeView["fields"][number];
type Obj = Record<string, unknown>;

const obj = (v: unknown): Obj => (v && typeof v === "object" ? (v as Obj) : {});
const first = (v: unknown): Obj => (Array.isArray(v) && v.length > 0 ? obj(v[0]) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const minute = (v: string | null) =>
  v && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) ? v.slice(0, 16) : null;
const day = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);

function localOf(utc: Date | null, zone: string | null): string | null {
  if (!utc) return null;
  try {
    return zone ? toLocal(utc, zone).local.slice(0, 16) : utc.toISOString().slice(0, 16);
  } catch {
    return null;
  }
}

const dbDayOf = (v: Date | null): string | null => {
  if (!v) return null;
  try {
    return fromDbDate(v);
  } catch {
    return v.toISOString().slice(0, 10);
  }
};

/** Spelling does not count ("TA 100" is "TA100"); a field the mail does not name is no change. */
export const same = (a: string | null, b: string | null) =>
  (a ?? "").replace(/\s+/g, "").toUpperCase() === (b ?? "").replace(/\s+/g, "").toUpperCase();

function differing(fields: Field[]): Field[] {
  return fields.filter((f) => f.after !== null && !same(f.after, f.before));
}

/** The stored status of any entry type that has one. */
async function statusOf(userId: string, target: EntryRefView): Promise<string | null> {
  const where = { id: target.id, userId };
  const select = { status: true } as const;
  const row = await (async () => {
    switch (target.type) {
      case "flight":
        return prisma.flight.findFirst({ where, select });
      case "lodgingStay":
        return prisma.lodgingStay.findFirst({ where, select });
      case "cruise":
        return prisma.cruise.findFirst({ where, select });
      case "railJourney":
        return prisma.railJourney.findFirst({ where, select });
      case "rentalBooking":
        return prisma.rentalBooking.findFirst({ where, select });
      case "busJourney":
        return prisma.busJourney.findFirst({ where, select });
      case "ferryJourney":
        return prisma.ferryJourney.findFirst({ where, select });
      default:
        return null;
    }
  })();
  return row?.status ?? null;
}

async function flightFields(userId: string, id: string, payload: Obj): Promise<Field[]> {
  const flight = await prisma.flight.findFirst({
    where: { id, userId },
    select: {
      flightNumber: true,
      departureTime: true,
      arrivalTime: true,
      depTimezone: true,
      arrTimezone: true,
    },
  });
  if (!flight) return [];
  const mailed = first(payload["flights"]);
  return differing([
    { field: "flightNumber", before: flight.flightNumber, after: str(mailed["flightNumber"]) },
    {
      field: "departureLocal",
      before: localOf(flight.departureTime, flight.depTimezone),
      after: minute(str(mailed["departureTime"])),
    },
    {
      field: "arrivalLocal",
      before: localOf(flight.arrivalTime, flight.arrTimezone),
      after: minute(str(mailed["arrivalTime"])),
    },
  ]);
}

async function stayFields(userId: string, id: string, payload: Obj): Promise<Field[]> {
  const stay = await prisma.lodgingStay.findFirst({
    where: { id, userId },
    select: { checkInDate: true, checkOutDate: true },
  });
  if (!stay) return [];
  const mailed = obj(first(payload["candidates"])["stay"]);
  return differing([
    { field: "checkIn", before: dbDayOf(stay.checkInDate), after: day(str(mailed["checkIn"])) },
    { field: "checkOut", before: dbDayOf(stay.checkOutDate), after: day(str(mailed["checkOut"])) },
  ]);
}

const list = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const key = (v: unknown) => (str(v) ?? "").toLowerCase();

/**
 * The stored values of a transport entry beyond flight and stay, named as `applyUpdate` writes
 * them: rail and ferry `departureLocal`/`arrivalLocal`, rental `pickupLocal`/`returnLocal`,
 * cruise `startDate`/`endDate` — plus `status`.
 */
async function transportValues(
  userId: string,
  target: EntryRefView
): Promise<Record<string, string | null> | null> {
  const where = { id: target.id, userId };
  const ride = {
    status: true,
    depStationName: true,
    departureTime: true,
    arrivalTime: true,
    depTimezone: true,
    arrTimezone: true,
  } as const;
  const timed = (r: {
    status: string;
    depStationName: string;
    departureTime: Date;
    arrivalTime: Date | null;
    depTimezone: string | null;
    arrTimezone: string | null;
  }) => ({
    status: r.status,
    depStationName: r.depStationName,
    departureLocal: localOf(r.departureTime, r.depTimezone),
    arrivalLocal: localOf(r.arrivalTime, r.arrTimezone),
  });
  switch (target.type) {
    case "railJourney": {
      const r = await prisma.railJourney.findFirst({ where, select: ride });
      return r ? timed(r) : null;
    }
    case "ferryJourney": {
      const r = await prisma.ferryJourney.findFirst({ where, select: ride });
      return r ? timed(r) : null;
    }
    case "rentalBooking": {
      const r = await prisma.rentalBooking.findFirst({
        where,
        select: {
          status: true,
          pickupTime: true,
          returnTime: true,
          pickupTimezone: true,
          returnTimezone: true,
        },
      });
      return r
        ? {
            status: r.status,
            pickupLocal: localOf(r.pickupTime, r.pickupTimezone),
            returnLocal: localOf(r.returnTime, r.returnTimezone),
          }
        : null;
    }
    case "cruise": {
      const r = await prisma.cruise.findFirst({
        where,
        select: { status: true, startDate: true, endDate: true },
      });
      return r
        ? { status: r.status, startDate: dbDayOf(r.startDate), endDate: dbDayOf(r.endDate) }
        : null;
    }
    default:
      return null;
  }
}

/**
 * The mailed leg or crossing that is this entry: the one leaving from the entry's station, or
 * the only one. Several and none from that station → nothing is compared (no false change).
 */
function mailedRide(rides: Obj[], depField: string, depStationName: string | null): Obj | null {
  if (rides.length === 1) return rides[0];
  const same = rides.filter((r) => key(r[depField]) === key(depStationName));
  return same.length === 1 ? same[0] : null;
}

async function transportFields(
  userId: string,
  target: EntryRefView,
  payload: Obj
): Promise<Field[]> {
  const stored = await transportValues(userId, target);
  if (!stored) return [];
  const pair = (a: string, b: string, mailedA: string | null, mailedB: string | null) =>
    differing([
      { field: a, before: stored[a] ?? null, after: mailedA },
      { field: b, before: stored[b] ?? null, after: mailedB },
    ]);
  switch (target.type) {
    case "railJourney": {
      const legs = list(first(payload["bookings"])["legs"]);
      const leg = mailedRide(legs, "depStationName", stored["depStationName"] ?? null);
      if (!leg) return [];
      return pair(
        "departureLocal",
        "arrivalLocal",
        minute(str(leg["departureLocal"])),
        minute(str(leg["arrivalLocal"]))
      );
    }
    case "ferryJourney": {
      const rides = list(first(payload["tickets"])["rides"]);
      const ride = mailedRide(rides, "depName", stored["depStationName"] ?? null);
      if (!ride) return [];
      return pair(
        "departureLocal",
        "arrivalLocal",
        minute(str(ride["departureLocal"])),
        minute(str(ride["arrivalLocal"]))
      );
    }
    case "rentalBooking": {
      const input = obj(first(payload["candidates"])["input"]);
      return pair(
        "pickupLocal",
        "returnLocal",
        minute(str(input["pickupLocal"])),
        minute(str(input["returnLocal"]))
      );
    }
    case "cruise": {
      const entry = first(payload["cruises"]);
      const input = entry["input"] ? obj(entry["input"]) : entry;
      return pair("startDate", "endDate", day(str(input["startDate"])), day(str(input["endDate"])));
    }
    default:
      return [];
  }
}

export function summaryOf(fields: Field[]): string {
  return fields.map((f) => `${f.before ?? "–"} → ${f.after ?? "–"}`).join("; ");
}

export async function buildChange(
  userId: string,
  intent: "change" | "cancellation",
  target: EntryRefView,
  payload: unknown
): Promise<ChangeView> {
  let fields: Field[] = [];
  if (intent === "cancellation") {
    const before = await statusOf(userId, target);
    fields = before === "cancelled" ? [] : [{ field: "status", before, after: "cancelled" }];
  } else if (target.type === "flight") {
    fields = await flightFields(userId, target.id, obj(payload));
  } else if (target.type === "lodgingStay") {
    fields = await stayFields(userId, target.id, obj(payload));
  } else {
    fields = await transportFields(userId, target, obj(payload));
  }
  return { intent, target, fields, summary: summaryOf(fields) };
}

/** The stored values of the fields `applyUpdate` / `applyCancellation` write, by field name. */
export async function currentValues(
  userId: string,
  target: EntryRefView
): Promise<Record<string, string | null>> {
  if (target.type === "flight") {
    const f = await prisma.flight.findFirst({
      where: { id: target.id, userId },
      select: {
        flightNumber: true,
        status: true,
        departureTime: true,
        arrivalTime: true,
        depTimezone: true,
        arrTimezone: true,
      },
    });
    if (!f) return {};
    return {
      flightNumber: f.flightNumber,
      status: f.status,
      departureLocal: localOf(f.departureTime, f.depTimezone),
      arrivalLocal: localOf(f.arrivalTime, f.arrTimezone),
    };
  }
  if (target.type === "lodgingStay") {
    const st = await prisma.lodgingStay.findFirst({
      where: { id: target.id, userId },
      select: { status: true, checkInDate: true, checkOutDate: true },
    });
    if (!st) return {};
    return {
      status: st.status,
      checkIn: dbDayOf(st.checkInDate),
      checkOut: dbDayOf(st.checkOutDate),
    };
  }
  const stored = await transportValues(userId, target);
  if (!stored) return {};
  const { depStationName: _station, ...values } = stored;
  return values;
}
