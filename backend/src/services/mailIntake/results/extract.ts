/**
 * The few facts a mail import result shows and matches on, read from the parser's body
 * (`ParsedDocumentBody`, the shape `/email-parse` answers). Read loosely on purpose: the body is
 * stored JSON from whatever parser version kept it, so a field that is missing or of another
 * type is "not read", never an error.
 */

export interface Extracted {
  kind: string | null;
  provider: string | null;
  /** `YYYY-MM-DD`, the booking's local start day. */
  startDate: string | null;
  /** `YYYY-MM-DD`; null for a booking that starts and ends on one day. */
  endDate: string | null;
  label: string | null;
  bookingReference: string | null;
  /** Flights only: the first segment's number, for the same-flight candidate match. */
  flightNumber: string | null;
}

type Obj = Record<string, unknown>;

const DAY = /^(\d{4}-\d{2}-\d{2})/;

const obj = (value: unknown): Obj | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Obj) : null;
const list = (value: unknown): Obj[] =>
  Array.isArray(value) ? value.map(obj).filter((v): v is Obj => v !== null) : [];
const str = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;
const day = (value: unknown): string | null => {
  const match = typeof value === "string" ? DAY.exec(value) : null;
  return match ? match[1] : null;
};

function route(points: Array<string | null>): string | null {
  const named = points.filter((p): p is string => !!p);
  const deduped = named.filter((p, i) => p !== named[i - 1]);
  return deduped.length >= 2 ? deduped.join(" → ") : (deduped[0] ?? null);
}

function span(
  start: string | null,
  end: string | null
): { startDate: string | null; endDate: string | null } {
  return { startDate: start, endDate: end && end !== start ? end : null };
}

const EMPTY: Omit<Extracted, "kind"> = {
  provider: null,
  startDate: null,
  endDate: null,
  label: null,
  bookingReference: null,
  flightNumber: null,
};

function flight(body: Obj): Omit<Extracted, "kind"> {
  const flights = list(body["flights"]);
  if (flights.length === 0) return EMPTY;
  const first = flights[0];
  const last = flights[flights.length - 1];
  return {
    provider: str(first["airline"]),
    ...span(day(first["departureTime"]), day(last["departureTime"])),
    label: route([str(first["departureCode"]), ...flights.map((f) => str(f["arrivalCode"]))]),
    bookingReference: str(first["bookingReference"]) ?? str(first["pnr"]),
    flightNumber: str(first["flightNumber"]),
  };
}

function lodging(body: Obj): Omit<Extracted, "kind"> {
  const first = list(body["candidates"])[0];
  if (!first) return EMPTY;
  const place = obj(first["lodging"]) ?? {};
  const stay = obj(first["stay"]) ?? {};
  const name = str(place["name"]) ?? str(first["lodgingName"]);
  return {
    ...EMPTY,
    provider: str(place["chainName"]) ?? name,
    ...span(day(stay["checkIn"]), day(stay["checkOut"])),
    label: name,
    bookingReference: str(stay["bookingReference"]),
  };
}

function cruise(body: Obj): Omit<Extracted, "kind"> {
  const entry = list(body["cruises"])[0];
  if (!entry) return EMPTY;
  // The parse route answers resolved cruises (`{ input, ship, … }`); the bare parser shape is
  // the fallback for a body kept by an older version.
  const first = obj(entry["input"]) ?? entry;
  return {
    ...EMPTY,
    provider: str(first["cruiseLine"]),
    ...span(day(first["startDate"]), day(first["endDate"])),
    label:
      str(first["routeName"]) ??
      str(first["shipName"]) ??
      str(first["shipNameOverride"]) ??
      str(obj(entry["ship"])?.["name"]),
    bookingReference: str(first["bookingReference"]),
  };
}

function rail(body: Obj): Omit<Extracted, "kind"> {
  const first = list(body["bookings"])[0];
  const legs = first ? list(first["legs"]) : [];
  if (!first || legs.length === 0) return EMPTY;
  const last = legs[legs.length - 1];
  return {
    ...EMPTY,
    provider: str(first["operator"]),
    ...span(day(legs[0]["departureLocal"]), day(last["arrivalLocal"] ?? last["departureLocal"])),
    label: route([str(legs[0]["depStationName"]), ...legs.map((l) => str(l["arrStationName"]))]),
    bookingReference: str(first["bookingReference"]),
  };
}

function rental(body: Obj): Omit<Extracted, "kind"> {
  const first = list(body["candidates"])[0];
  if (!first) return EMPTY;
  const input = obj(first["input"]) ?? {};
  const pickup = obj(input["pickupStation"]) ?? {};
  return {
    ...EMPTY,
    provider: str(first["provider"]),
    ...span(day(input["pickupLocal"]), day(input["returnLocal"])),
    label: str(pickup["name"]),
    bookingReference: str(first["confirmationNumber"]),
  };
}

function ride(body: Obj): Omit<Extracted, "kind"> {
  const first = list(body["tickets"])[0];
  const rides = first ? list(first["rides"]) : [];
  if (!first || rides.length === 0) return EMPTY;
  const last = rides[rides.length - 1];
  return {
    ...EMPTY,
    provider: str(first["operator"]),
    ...span(day(rides[0]["departureLocal"]), day(last["arrivalLocal"] ?? last["departureLocal"])),
    label: route([str(rides[0]["depName"]), ...rides.map((r) => str(r["arrName"]))]),
    bookingReference: str(first["bookingReference"]),
  };
}

function travelPackage(body: Obj): Omit<Extracted, "kind"> {
  const pkg = obj(body["package"]);
  if (!pkg) return EMPTY;
  return {
    ...EMPTY,
    provider: str(pkg["operator"]) ?? str(pkg["provider"]),
    ...span(day(pkg["startDate"]), day(pkg["endDate"])),
    label: str(pkg["name"]) ?? str(pkg["title"]),
    bookingReference: str(pkg["bookingReference"]),
  };
}

function place(body: Obj): Omit<Extracted, "kind"> {
  const first = list(body["candidates"])[0];
  return first
    ? { ...EMPTY, label: str(first["name"]), startDate: day(first["visitedAt"]) }
    : EMPTY;
}

const READERS: Record<string, (body: Obj) => Omit<Extracted, "kind">> = {
  flight,
  lodging,
  cruise,
  rail,
  rental,
  bus: ride,
  ferry: ride,
  package: travelPackage,
  place,
};

export function extractFacts(payload: unknown): Extracted {
  const body = obj(payload);
  const kind = body ? str(body["domain"]) : null;
  const reader = kind ? READERS[kind] : undefined;
  return { kind, ...(reader && body ? reader(body) : EMPTY) };
}
