/**
 * What each shareable entry carries on the trip-share wire (spec 2026-10-20 §4): its fact list
 * (`services/sharing/facts/*`) minus the sender's catalogue ids, plus the references that stand
 * for them. Each shape is typed `Record<field, Codec>` against its fact list, so a fact added to
 * a list is a compile error here until someone decides how it travels, and an extra key is one
 * too. `wireShapes.test.ts` holds the same inventory at run time.
 *
 * Catalogue ids never travel: a ship goes by IMO, a port by UN/LOCODE, a rail station by its
 * source id and UIC code, an airport by ICAO and IATA — each with name and position, so the
 * receiver can keep what its own catalogue does not hold. A lodging chain goes by name, and only
 * a catalogue chain (a chain a user made is their own row, S1 rule).
 */
import { z } from "../../../../schemas/zod";
import { SHARE_ENTITIES, type ShareEntity } from "../../shareTypes";
import type {
  DocumentFactField,
  BusFactField,
  CruiseFactField,
  CruiseLegFactField,
  CruiseStopFactField,
  FerryFactField,
  FlightFactField,
  LodgingFactField,
  LodgingStayFactField,
  PlaceFactField,
  PlaceVisitFactField,
  RailFactField,
  RentalFactField,
  RoadtripFactField,
  RoadtripLegFactField,
  RoadtripStationFactField,
  TourFactField,
  TourTrackFactField,
  StopFactField,
  TripFactField,
} from "../../facts";
import { lat, lon, portRef, shipRef } from "../../../trip/exchange/publicHalf";
import * as C from "./codec";
import type { Codec } from "./codec";
import { DOCUMENT_FORMATS, DOCUMENT_KINDS } from "../../../documents/documentFormats";
import { SHARE_DOCUMENT_MAX_BYTES } from "../../documents/limits";

/** The sender's catalogue ids per entity, and the reference that replaces each on the wire. */
export const CATALOGUE_REFS = {
  flight: {},
  lodgingStay: {},
  cruise: { shipId: "ship", departurePortId: "departurePort", arrivalPortId: "arrivalPort" },
  rail: { depStationId: "depStation", arrStationId: "arrStation" },
  bus: {},
  ferry: {},
  rental: { pickupAirportId: "pickupAirport", returnAirportId: "returnAirport" },
  placeVisit: {},
  roadtrip: {},
  tour: {},
  stop: {},
  document: {},
} as const satisfies Readonly<Record<ShareEntity, Readonly<Record<string, string>>>>;
export const CRUISE_STOP_REFS = { portId: "port" } as const;
export const CRUISE_LEG_REFS = { fromPortId: "fromPort", toPortId: "toPort" } as const;

export const stationRef = z.strictObject({
  sourceId: z.string().max(200).nullable(),
  uic: z.string().max(40).nullable(),
  name: z.string().max(200),
  lat,
  lon,
});
export const airportRef = z.strictObject({
  icao: z.string().max(8).nullable(),
  iata: z.string().max(8).nullable(),
  name: z.string().max(200),
  lat,
  lon,
});
/**
 * Types a stop's reference never names on the wire: a stop, a roadtrip and a tour wrap nothing,
 * and a place visit is newer than the wire's reference enum — a server from before rc.53 would
 * refuse the whole stop over it. A stop that wraps a visit arrives unwrapped.
 */
export const WIRE_REF_EXCLUDED: ReadonlySet<ShareEntity> = new Set([
  "stop",
  "roadtrip",
  "tour",
  "placeVisit",
]);
/** The entry a timeline stop wraps, by its share key; resolved like locally (stops come last). */
export const entryRef = z.strictObject({
  entity: z.enum(
    // A place visit is never a stop's wrapped entry on the wire (`WIRE_REF_EXCLUDED`).
    SHARE_ENTITIES.filter((e) => !WIRE_REF_EXCLUDED.has(e)) as [ShareEntity, ...ShareEntity[]]
  ),
  shareKey: z.string().uuid(),
});
export type StationRef = z.infer<typeof stationRef>;
export type AirportRef = z.infer<typeof airportRef>;
export type EntryWireRef = z.infer<typeof entryRef>;

type Replace<F extends string, R extends Readonly<Record<string, string>>> =
  Exclude<F, keyof R> | R[keyof R];
type Shape<K extends string> = Readonly<Record<K, Codec>>;

const port = C.readOnly(portRef);
const optPort = C.readOnly(portRef.nullable());

export const FLIGHT_SHAPE = {
  airline: C.optText(),
  airlineIata: C.optText(8),
  airlineIcao: C.optText(8),
  operatingAirline: C.optText(),
  operatingAirlineIata: C.optText(8),
  operatingAirlineIcao: C.optText(8),
  isCodeshare: C.optBool,
  flightNumber: C.optText(40),
  callsign: C.optText(40),
  aircraft: C.optText(),
  aircraftRegistration: C.optText(40),
  aircraftModeS: C.optText(40),
  depIcao: C.optText(8),
  depIata: C.optText(8),
  depName: C.optText(),
  depLat: C.latitude,
  depLon: C.longitude,
  arrIcao: C.optText(8),
  arrIata: C.optText(8),
  arrName: C.optText(),
  arrLat: C.latitude,
  arrLon: C.longitude,
  departureTime: C.optInstant,
  arrivalTime: C.optInstant,
  depTimeSemantics: C.text(40),
  arrTimeSemantics: C.text(40),
  depTimezone: C.timeZone,
  arrTimezone: C.timeZone,
  depPrecision: C.optText(40),
  arrPrecision: C.optText(40),
  status: C.status,
  gate: C.optText(40),
  terminal: C.optText(40),
  actualDeparture: C.optInstant,
  actualArrival: C.optInstant,
  delayMinutes: C.optInt,
  runwayDepartureTime: C.optInstant,
  runwayArrivalTime: C.optInstant,
  actualRoute: C.geometry,
  overflownCountries: C.strings,
  routeDistance: C.optNum,
  routeSource: C.optText(80),
  co2Kg: C.optNum,
  specialType: C.optText(80),
  eventLat: C.optLatitude,
  eventLon: C.optLongitude,
  eventLabel: C.optText(),
  patternLat: C.optLatitude,
  patternLon: C.optLongitude,
  specialData: C.json,
  notes: C.note,
} as const satisfies Shape<FlightFactField>;

export const HOUSE_SHAPE = {
  countryVisitKind: C.text(40),
  type: C.text(40),
  name: C.name(),
  address: C.optText(),
  city: C.optText(200),
  country: C.optText(200),
  isoCountryCode: C.optText(8),
  lat: C.optLatitude,
  lon: C.optLongitude,
  stars: C.optInt,
  website: C.optText(),
  wikidataId: C.optText(40),
  amenities: C.strings,
  chain: C.optText(200),
} as const satisfies Shape<LodgingFactField | "chain">;

export const STAY_SHAPE = {
  checkIn: C.optInstant,
  checkOut: C.optInstant,
  checkInTime: C.optText(16),
  checkOutTime: C.optText(16),
  checkInDate: C.optDay,
  checkOutDate: C.optDay,
  checkInAt: C.optInstant,
  checkOutAt: C.optInstant,
  stayZone: C.timeZone,
  datePrecision: C.text(40),
  nights: C.optInt,
  status: C.status,
  board: C.optText(80),
  lodging: C.object(HOUSE_SHAPE),
  notes: C.note,
} as const satisfies Shape<LodgingStayFactField | "lodging">;

export const CRUISE_STOP_SHAPE = {
  port: optPort,
  dayNumber: C.int,
  date: C.optInstant,
  isAtSea: C.bool,
  arrivalTime: C.optInstant,
  departureTime: C.optInstant,
  arrivalUtc: C.optInstant,
  departureUtc: C.optInstant,
  stopZone: C.timeZone,
  stopDate: C.optDay,
  timePrecision: C.optText(40),
  unresolvedPortName: C.optText(200),
} as const satisfies Shape<Replace<CruiseStopFactField, typeof CRUISE_STOP_REFS>>;

export const CRUISE_LEG_SHAPE = {
  ordinal: C.int,
  fromPort: port,
  toPort: port,
  distanceKm: C.num,
  method: C.text(80),
  routerVersion: C.text(80),
  dataVersion: C.optText(80),
  confidence: C.text(40),
  computedAt: C.instant,
} as const satisfies Shape<Replace<CruiseLegFactField, typeof CRUISE_LEG_REFS>>;

/** A hand-drawn line between two ports (2026-11-24): `[lon, lat]` pairs, as the editor stores them. */
export const CRUISE_LEG_ROUTE_SHAPE = {
  fromPort: port,
  toPort: port,
  waypoints: C.readOnly(
    z
      .array(z.tuple([lon, lat]))
      .min(2)
      .max(64)
  ),
} as const;

/**
 * The lines are newer than the wire (2026-11-24): a sender from before omits them, and the
 * receiver reads that as "not said" (null), never as "no lines". A receiver from before never
 * sees them — the outbox strips them for a peer that does not name `leg-routes`.
 */
const legRoutes: C.Codec = {
  wire: z
    .array(C.strictShape(CRUISE_LEG_ROUTE_SHAPE))
    .max(400)
    .nullish()
    .transform((v) => v ?? null),
  encode: (v) =>
    Array.isArray(v)
      ? v.map((r) => C.encodeShape(CRUISE_LEG_ROUTE_SHAPE, r as Record<string, unknown>))
      : null,
};

export const CRUISE_SHAPE = {
  ship: C.readOnly(shipRef.nullable()),
  shipNameOverride: C.optText(200),
  cruiseLine: C.optText(200),
  departurePort: optPort,
  arrivalPort: optPort,
  routeName: C.optText(300),
  startDate: C.optInstant,
  endDate: C.optInstant,
  startDay: C.optDay,
  endDay: C.optDay,
  startZone: C.timeZone,
  endZone: C.timeZone,
  status: C.status,
  stops: C.list(C.object(CRUISE_STOP_SHAPE), 400),
  legs: C.list(C.object(CRUISE_LEG_SHAPE), 400),
  legRoutes,
  notes: C.note,
} as const satisfies Shape<
  Replace<CruiseFactField, (typeof CATALOGUE_REFS)["cruise"]> | "stops" | "legs" | "legRoutes"
>;

const station = C.readOnly(stationRef.nullable());

export const RAIL_SHAPE = {
  operator: C.optText(200),
  trainCategory: C.optText(80),
  trainNumber: C.optText(80),
  depStationName: C.name(200),
  depStationCode: C.optText(40),
  depStation: station,
  depLat: C.latitude,
  depLon: C.longitude,
  depCountry: C.optText(200),
  depTimezone: C.timeZone,
  arrStationName: C.name(200),
  arrStationCode: C.optText(40),
  arrStation: station,
  arrLat: C.latitude,
  arrLon: C.longitude,
  arrCountry: C.optText(200),
  arrTimezone: C.timeZone,
  departureTime: C.instant,
  arrivalTime: C.optInstant,
  depPrecision: C.optText(40),
  arrPrecision: C.optText(40),
  distanceKm: C.optNum,
  distanceSource: C.optText(80),
  geometry: C.geometry,
  geometrySource: C.text(80),
  actualDepartureTime: C.optInstant,
  actualArrivalTime: C.optInstant,
  lookupProvider: C.optText(80),
  lookupRef: C.optText(),
  status: C.status,
  delayMinutes: C.optInt,
  transitMode: C.railTransitMode,
  notes: C.note,
} as const satisfies Shape<Replace<RailFactField, (typeof CATALOGUE_REFS)["rail"]>>;

/** Bus and ferry share their terminal columns; each adds its own service fields. */
const TERMINALS = {
  depStationName: C.name(200),
  depAddress: C.optText(),
  depLat: C.latitude,
  depLon: C.longitude,
  depCountry: C.optText(200),
  depTimezone: C.timeZone,
  arrStationName: C.name(200),
  arrAddress: C.optText(),
  arrLat: C.latitude,
  arrLon: C.longitude,
  arrCountry: C.optText(200),
  arrTimezone: C.timeZone,
  departureTime: C.instant,
  arrivalTime: C.optInstant,
  depPrecision: C.optText(40),
  arrPrecision: C.optText(40),
  distanceKm: C.optNum,
  distanceSource: C.optText(80),
  geometry: C.geometry,
  geometrySource: C.text(80),
  actualDepartureTime: C.optInstant,
  actualArrivalTime: C.optInstant,
  status: C.status,
  delayMinutes: C.optInt,
} as const;

export const BUS_SHAPE = {
  operator: C.optText(200),
  lineName: C.optText(200),
  rideKind: C.optText(40),
  ...TERMINALS,
  notes: C.note,
} as const satisfies Shape<BusFactField>;

export const FERRY_SHAPE = {
  operator: C.optText(200),
  vesselName: C.optText(200),
  ...TERMINALS,
  manualScope: C.ferryManualScope,
  notes: C.note,
} as const satisfies Shape<FerryFactField>;

const airport = C.readOnly(airportRef.nullable());

export const RENTAL_SHAPE = {
  provider: C.name(200),
  operatedBy: C.optText(200),
  pickupStationName: C.name(200),
  pickupAddress: C.optText(),
  pickupAirport: airport,
  pickupLat: C.latitude,
  pickupLon: C.longitude,
  pickupCountry: C.optText(200),
  pickupTimezone: C.requiredTimeZone,
  returnStationName: C.name(200),
  returnAddress: C.optText(),
  returnAirport: airport,
  returnLat: C.latitude,
  returnLon: C.longitude,
  returnCountry: C.optText(200),
  returnTimezone: C.requiredTimeZone,
  pickupTime: C.instant,
  returnTime: C.instant,
  pickupPrecision: C.text(40),
  returnPrecision: C.text(40),
  actualPickupTime: C.optInstant,
  actualReturnTime: C.optInstant,
  actualPickupPrecision: C.optText(40),
  actualReturnPrecision: C.optText(40),
  vehicleClass: C.optText(80),
  acrissCode: C.optText(8),
  vehicleExample: C.optText(200),
  vehicleDriven: C.optText(200),
  licensePlate: C.optText(40),
  odometerOutKm: C.optInt,
  odometerInKm: C.optInt,
  distanceKm: C.optInt,
  distanceSource: C.optText(80),
  mileagePolicy: C.optText(80),
  mileageCapKm: C.optInt,
  fuelPolicy: C.optText(80),
  status: C.status,
  notes: C.note,
} as const satisfies Shape<Replace<RentalFactField, (typeof CATALOGUE_REFS)["rental"]>>;

const optEntry = C.readOnly(entryRef.nullable());

export const STOP_SHAPE = {
  orderIdx: C.int,
  domain: C.optText(40),
  title: C.name(300),
  description: C.optText(5_000),
  startDate: C.optInstant,
  endDate: C.optInstant,
  lat: C.optLatitude,
  lon: C.optLongitude,
  startUtc: C.optInstant,
  endUtc: C.optInstant,
  stopZone: C.timeZone,
  precision: C.optText(40),
  sourceRef: optEntry,
  lodgingStayRef: optEntry,
  notes: C.note,
} as const satisfies Shape<StopFactField | "sourceRef" | "lodgingStayRef">;

const uuid = C.readOnly(z.string().uuid());

export const ROADTRIP_STATION_SHAPE = {
  key: uuid,
  routeOrderIdx: C.int,
  orderIdx: C.int,
  domain: C.optText(40),
  title: C.text(300),
  description: C.optText(5_000),
  startDate: C.optInstant,
  endDate: C.optInstant,
  lat: C.optLatitude,
  lon: C.optLongitude,
  startUtc: C.optInstant,
  endUtc: C.optInstant,
  stopZone: C.timeZone,
  precision: C.optText(40),
  overnight: C.bool,
  viaPoint: C.bool,
  countryVisitKind: C.text(40),
  lodgingStayRef: optEntry,
} as const satisfies Shape<RoadtripStationFactField | "key" | "lodgingStayRef">;

export const ROADTRIP_LEG_SHAPE = {
  fromKey: uuid,
  toKey: uuid,
  ferryKey: C.readOnly(z.string().uuid().nullable()),
  distanceKm: C.num,
  source: C.text(40),
  mode: C.text(40),
  confidence: C.text(40),
  waypoints: C.geometry,
  drivingMinutes: C.optInt,
} as const satisfies Shape<RoadtripLegFactField | "fromKey" | "toKey" | "ferryKey">;

export const ROADTRIP_SHAPE = {
  name: C.name(300),
  mode: C.text(40),
  orderIdx: C.int,
  vehicle: C.optText(40),
  vehicleName: C.optText(200),
  stations: C.list(C.object(ROADTRIP_STATION_SHAPE), 400),
  routeLegs: C.list(C.object(ROADTRIP_LEG_SHAPE), 800),
  notes: C.note,
} as const satisfies Shape<RoadtripFactField | "stations" | "routeLegs">;

/** The most recorded tracks one tour carries on the wire (the receiver refuses more). */
export const TOUR_MAX_TRACKS = 60;

export const TOUR_TRACK_SHAPE = {
  key: C.text(200),
  source: C.text(40),
  name: C.optText(300),
  startedAt: C.instant,
  endedAt: C.instant,
  geometry: C.geometry,
  segmentStarts: C.geometry,
  cumulativeKm: C.geometry,
  pointCount: C.int,
  jitterDropped: C.optInt,
  distanceKm: C.num,
  truncated: C.bool,
  elevations: C.geometry,
  ascentM: C.optNum,
  descentM: C.optNum,
  movingSeconds: C.optInt,
} as const satisfies Shape<TourTrackFactField | "key">;

export const TOUR_SHAPE = {
  name: C.name(300),
  mode: C.text(40),
  orderIdx: C.int,
  activity: C.optText(40),
  tourDate: C.optDay,
  tourStartMinute: C.optInt,
  stations: C.list(C.object(ROADTRIP_STATION_SHAPE), 400),
  routeLegs: C.list(C.object(ROADTRIP_LEG_SHAPE), 800),
  tracks: C.list(C.object(TOUR_TRACK_SHAPE), TOUR_MAX_TRACKS),
  notes: C.note,
} as const satisfies Shape<TourFactField | "stations" | "routeLegs" | "tracks">;

/**
 * A document's entry on the wire (2026-11-29): any entry type but a stop or a document. Its own
 * enum, newer than `entryRef`'s, because it travels only to a server that names `share-documents`.
 */
export const documentEntryRef = z.strictObject({
  entity: z.enum(
    SHARE_ENTITIES.filter((e) => e !== "stop" && e !== "document") as [
      ShareEntity,
      ...ShareEntity[],
    ]
  ),
  shareKey: z.string().uuid(),
});
const SHA256_HEX = /^[0-9a-f]{64}$/;

/** A document's facts (`DOCUMENT_FACT_FIELDS`): what the receiver is shown and checks the bytes by. */
export const DOCUMENT_SHAPE = {
  originalName: C.optText(200),
  format: C.readOnly(z.enum(DOCUMENT_FORMATS)),
  mimetype: C.text(120),
  sizeBytes: C.readOnly(z.number().int().min(1).max(SHARE_DOCUMENT_MAX_BYTES)),
  sha256: C.readOnly(z.string().regex(SHA256_HEX)),
  kind: C.readOnly(z.enum(DOCUMENT_KINDS).nullable()),
  issuedOn: C.optDay,
  entryRef: C.readOnly(documentEntryRef.nullable()),
} as const satisfies Shape<DocumentFactField | "entryRef">;

/** The trip's own facts, as an offer carries them (`TRIP_FACT_FIELDS`). */
export const TRIP_SHAPE = {
  name: C.name(200),
  description: C.optText(5_000),
  color: C.text(32),
  icon: C.optText(80),
  startDate: C.optInstant,
  endDate: C.optInstant,
  startDay: C.optDay,
  endDay: C.optDay,
  startZone: C.timeZone,
  endZone: C.timeZone,
  status: C.status,
  originLabel: C.optText(200),
  destinationLabel: C.optText(200),
  countries: C.strings,
} as const satisfies Shape<TripFactField>;

const PLACE_SHAPE = {
  name: C.name(300),
  localName: C.optText(300),
  category: C.text(60),
  lat: C.latitude,
  lon: C.longitude,
  address: C.optText(300),
  city: C.optText(200),
  country: C.optText(200),
  isoCountryCode: C.optText(8),
  externalRef: C.optText(200),
} as const satisfies Shape<PlaceFactField>;

export const PLACE_VISIT_SHAPE = {
  visitedAt: C.optInstant,
  visitedAtUtc: C.optInstant,
  visitedZone: C.timeZone,
  visitedPrecision: C.optText(40),
  purpose: C.optText(40),
  purposeKey: C.optText(120),
  notes: C.note,
  place: C.object(PLACE_SHAPE),
} as const satisfies Shape<PlaceVisitFactField | "place">;

export const ENTRY_SHAPES: Readonly<Record<ShareEntity, Readonly<Record<string, Codec>>>> = {
  flight: FLIGHT_SHAPE,
  lodgingStay: STAY_SHAPE,
  cruise: CRUISE_SHAPE,
  rail: RAIL_SHAPE,
  bus: BUS_SHAPE,
  ferry: FERRY_SHAPE,
  rental: RENTAL_SHAPE,
  placeVisit: PLACE_VISIT_SHAPE,
  roadtrip: ROADTRIP_SHAPE,
  tour: TOUR_SHAPE,
  stop: STOP_SHAPE,
  document: DOCUMENT_SHAPE,
};

const shareKey = z.string().uuid();

/** One entry on the wire: `{ entity, shareKey, facts }`, discriminated on `entity`. */
export const wireEntrySchema = z.discriminatedUnion(
  "entity",
  SHARE_ENTITIES.map((entity) =>
    z.strictObject({
      entity: z.literal(entity),
      shareKey,
      facts: C.strictShape(ENTRY_SHAPES[entity]),
    })
  ) as unknown as [z.ZodObject, ...z.ZodObject[]]
);
export type WireEntry = { entity: ShareEntity; shareKey: string; facts: Record<string, unknown> };

export const wireTripSchema = C.strictShape(TRIP_SHAPE);
