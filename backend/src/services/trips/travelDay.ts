import { prisma } from "../../db";
import { now as clockNow } from "../../shared/time/clock";
import { tripDay } from "../../shared/time/travelDay";
import { currentZoneOf } from "../travtrack/travelDay/current";

/**
 * "Tag N von M" of a trip under way (ADR 0004 §5, §9): `today` is the date on the wall where the
 * person is, not the profile calendar. DISPLAY ONLY — the status of a trip is rule 5 and never
 * reads this (`tripStatusBounds`). `X-Client-Zone` is the device's zone now, for this response.
 */
export interface TripTravelDay {
  n: number;
  m: number;
  today: string;
  zone: string;
}

type TripSpan = {
  id: string;
  startDate: Date | null;
  endDate: Date | null;
  startDay?: Date | null;
  endDay?: Date | null;
};

const dayOf = (day: Date | null | undefined, anchor: Date | null): string | null => {
  const d = day ?? anchor;
  return d ? d.toISOString().slice(0, 10) : null;
};

const DAY_MS = 86_400_000;

/** `travelDay` per trip id; null for a trip not under way on the traveller's calendar. */
export async function tripTravelDays(
  userId: string,
  trips: readonly TripSpan[],
  clientZone: string | null = null
): Promise<Map<string, TripTravelDay | null>> {
  const out = new Map<string, TripTravelDay | null>();
  const spans = trips.map((t) => ({
    id: t.id,
    start: dayOf(t.startDay, t.startDate),
    end: dayOf(t.endDay, t.endDate),
  }));
  // The date on the traveller's wall is within a day of the server's UTC date either way.
  const nowMs = clockNow().getTime();
  const lo = new Date(nowMs - DAY_MS).toISOString().slice(0, 10);
  const hi = new Date(nowMs + DAY_MS).toISOString().slice(0, 10);
  const candidates = spans.filter((s) => s.start && s.end && s.start <= hi && s.end >= lo);
  const current = candidates.length > 0 ? await currentZoneOf(userId, { clientZone }) : null;
  for (const s of spans) {
    const live = current && s.start && s.end && s.start <= current.today && current.today <= s.end;
    out.set(
      s.id,
      live
        ? {
            ...tripDay({ startDate: s.start!, endDate: s.end!, today: current.today }),
            today: current.today,
            zone: current.zone,
          }
        : null
    );
  }
  return out;
}
