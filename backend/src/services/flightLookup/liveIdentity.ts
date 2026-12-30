import NodeCache from "node-cache";
import type { Flight } from "../../prisma";
import { normalizeRegistration } from "../../shared/aircraftRegistration";
import { toLocalDateString } from "../../utils/timezone";
import type { FlightLookupResult } from "../flightLookup";

type Leg = Pick<
  Flight,
  "id" | "flightNumber" | "departureTime" | "aircraftRegistration" | "callsign" | "aircraftModeS"
>;
type Identity = Pick<Leg, "aircraftRegistration" | "callsign">;
type Observation = { stored: Identity; reported: Identity };

// A live observation is useful even while the user is reviewing the change.
// Keep it separate from the logbook: a swap must not rewrite a recorded tail.
const observations = new NodeCache({ stdTTL: 24 * 60 * 60, checkperiod: 600 });
const key = (flight: Leg, userId: string) =>
  JSON.stringify([userId, flight.id, flight.flightNumber, flight.departureTime]);

export function atcCallsign(raw: string | null | undefined): string | null {
  const value = raw?.trim().toUpperCase();
  return value && /^[A-Z0-9]{1,8}$/.test(value) ? value : null;
}

function differs(stored: string | null, reported: string | null | undefined): boolean {
  return !!stored && !!reported && stored.toUpperCase() !== reported.toUpperCase();
}

// Only an unchanged field or the accepted proposal still matches the observation.
// An edit made after the lookup takes precedence even for live polls.
function currentObservation(flight: Leg, userId: string): Identity | undefined {
  const observation = observations.get<Observation>(key(flight, userId));
  if (!observation) return;
  const { stored, reported } = observation;
  for (const field of ["aircraftRegistration", "callsign"] as const) {
    if (flight[field] !== stored[field] && flight[field] !== reported[field]) return;
  }
  return reported;
}

/** Use only a dated provider's report about this leg, never a live callsign guess. */
export function observePreDepartureIdentity(
  flight: Flight,
  data: FlightLookupResult,
  departure: Date,
  zone: string | null,
  now: Date
): Partial<Identity> {
  if (
    (data.source !== "aeroapi" && data.source !== "aerodatabox") ||
    flight.depTimeSemantics === "DATE_ONLY" ||
    (flight.depPrecision && flight.depPrecision !== "minute") ||
    flight.actualDeparture ||
    flight.actualArrival ||
    data.actualDeparture ||
    data.actualArrival ||
    data.statusOverride ||
    departure <= now ||
    toLocalDateString(departure, zone) !== toLocalDateString(now, zone) ||
    differs(flight.depIata, data.departure?.iata) ||
    differs(flight.depIcao, data.departure?.icao) ||
    differs(flight.arrIata, data.arrival?.iata) ||
    differs(flight.arrIcao, data.arrival?.icao)
  )
    return {};

  const aircraftRegistration = normalizeRegistration(data.aircraftRegistration);
  const callsign = atcCallsign(data.callsign);
  if (!aircraftRegistration && !callsign) return {};

  const previous = currentObservation(flight, flight.userId);
  const changedTail = previous && differs(previous.aircraftRegistration, aircraftRegistration);
  observations.set<Observation>(key(flight, flight.userId), {
    stored: { aircraftRegistration: flight.aircraftRegistration, callsign: flight.callsign },
    reported: {
      aircraftRegistration: aircraftRegistration ?? previous?.aircraftRegistration ?? null,
      callsign: callsign ?? (changedTail ? null : (previous?.callsign ?? null)),
    },
  });
  return {
    ...(!flight.aircraftRegistration?.trim() && aircraftRegistration
      ? { aircraftRegistration }
      : {}),
    ...(!flight.callsign?.trim() && callsign ? { callsign } : {}),
  };
}

/** A different tail invalidates the old transponder and callsign as a pair. */
export function liveIdentity(flight: Leg, userId: string): Identity & Pick<Leg, "aircraftModeS"> {
  const latest = currentObservation(flight, userId);
  if (!latest) return flight;
  const swapped = differs(
    normalizeRegistration(flight.aircraftRegistration),
    latest.aircraftRegistration
  );
  return {
    aircraftModeS: swapped ? null : flight.aircraftModeS,
    aircraftRegistration: latest.aircraftRegistration ?? flight.aircraftRegistration,
    callsign: latest.callsign ?? (swapped ? null : flight.callsign),
  };
}
