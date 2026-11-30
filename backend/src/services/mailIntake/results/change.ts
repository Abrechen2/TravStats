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
  return {};
}
