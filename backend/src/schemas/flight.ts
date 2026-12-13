import { z } from "./zod";
import { purposeField } from "./purpose";
import { normalizeRegistration } from "../shared/aircraftRegistration";
import { receiptUrlValidator } from "./receiptUrl";
import { chronologyProblem, departsInFuture } from "../shared/flightChronology";
import { wallClockExists } from "../shared/wallClockExistence";
import { partialForUpdate } from "./partialUpdate";
import { onlineCheckInInputShape } from "./deadlines";
import { TRACKER_DATA_SOURCES } from "../services/parsers/trackers/formats";

export const airportSchema = z.object({
  icao: z.string().nullable().optional(),
  iata: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
});

// "" and null both mean "clear" on the wire; undefined means "don't change"
// on update. Collapsing "" to undefined made clearing impossible from the
// edit forms — a blanked field turned into "keep the old value".
const emptyStringToNull = z
  .string()
  .nullable()
  .optional()
  .transform((v) => (v === "" ? null : v));

// Local wall-clock datetime — `YYYY-MM-DDTHH:mm` or with seconds. Deliberately
// no timezone suffix: timezone is conveyed in the paired *Timezone field so
// the server (not the browser) does the IANA conversion to UTC.
const LOCAL_DATETIME_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;
/**
 * The runtime schema stays strict: `dayOnlyToWallClock` turns a bare day into the noon anchor
 * BEFORE parsing, and only when the matching semantics is `DATE_ONLY`, so a day without it is
 * still refused here. The PUBLISHED pattern names both forms (the OpenAPI override below), or a
 * client validating against /api/v1/openapi.json could never send a day-only flight.
 */
export const PUBLISHED_LOCAL_PATTERN = "^\\d{4}-\\d{2}-\\d{2}(T\\d{2}:\\d{2}(:\\d{2})?)?$";
const localDateTime = z
  .string()
  .regex(
    LOCAL_DATETIME_REGEX,
    "Expected YYYY-MM-DDTHH:mm or YYYY-MM-DDTHH:mm:ss (a bare YYYY-MM-DD only with DATE_ONLY semantics)"
  )
  .openapi({
    pattern: PUBLISHED_LOCAL_PATTERN,
    description:
      "Wall clock at the airport, `YYYY-MM-DDTHH:mm[:ss]`; or a bare `YYYY-MM-DD` when the " +
      "matching `depTimeSemantics`/`arrTimeSemantics` is `DATE_ONLY` (stored at noon). A bare " +
      "day without DATE_ONLY is a 400.",
  });

const LOCAL_DAY_REGEX = /^\d{4}-\d{2}-\d{2}$/;
/** The wall clock a date-only flight is stored at — the form's noon (forgejo#273). */
const DATE_ONLY_ANCHOR = "T12:00";

/**
 * A bare `YYYY-MM-DD` in `departureLocal` / `arrivalLocal` is accepted with
 * `DATE_ONLY` semantics and becomes the form's noon anchor, so the API writes
 * the same instant the historical form does and one convention holds in the
 * column (GitHub #403). Without DATE_ONLY the day is left alone and the regex
 * above refuses it — a day is not a wall clock a flight can be timed by.
 */
export function dayOnlyToWallClock(input: unknown): unknown {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return input;
  const body = { ...(input as Record<string, unknown>) };
  const sides = [
    ["departureLocal", "depTimeSemantics"],
    ["arrivalLocal", "arrTimeSemantics"],
  ] as const;
  for (const [localKey, semanticsKey] of sides) {
    const value = body[localKey];
    if (typeof value !== "string" || body[semanticsKey] !== "DATE_ONLY") continue;
    if (!LOCAL_DAY_REGEX.test(value)) continue;
    const real = new Date(`${value}T00:00:00Z`);
    if (Number.isNaN(real.getTime()) || real.toISOString().slice(0, 10) !== value) continue;
    body[localKey] = `${value}${DATE_ONLY_ANCHOR}`;
  }
  return body;
}

function isValidIanaTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
// The message IS the code: the error handler answers it with 422 ZONE_UNKNOWN
// and the field, like every other time-model refusal (ADR 0002).
const ianaTimezone = z.string().refine(isValidIanaTimezone, { message: "ZONE_UNKNOWN" });

const foldField = z
  .enum(["earlier", "later"])
  .optional()
  .nullable()
  .describe(
    "Which occurrence of a wall clock the zone shows twice (the autumn hour): " +
      "`earlier` by default, `later` for the second (ADR 0002, owner decision Q5)."
  );

/**
 * Canonical flight-number normalisation: strip every whitespace character
 * (incl. tabs and non-breaking spaces) and uppercase. Empty results collapse
 * to undefined so optional fields stay nullable. Used by both the Zod schema
 * and any code path that needs to compare flight numbers across sources
 * (importers, dedupe-hint, etc.).
 */
export function normalizeFlightNumber(v: string | undefined | null): string | undefined {
  if (!v) return undefined;
  const cleaned = v.replace(/\s+/g, "").toUpperCase();
  return cleaned === "" ? undefined : cleaned;
}

/**
 * Flight number in the form flight-data PROVIDERS use: the IATA designator
 * followed by the number WITHOUT leading zeros.
 *
 * Airlines print zero-padded numbers on itineraries ("EK051"), but AirLabs,
 * Aviationstack and AeroDataBox all key on the unpadded IATA form ("EK51").
 * Querying the padded form returns an empty result set — verified against
 * AirLabs on 2026-08-11: `flight_iata=EK051` → 0 records, `flight_iata=EK51`
 * → the real flight. Every zero-padded booking (Emirates, Qatar, Gulf Air,
 * EgyptAir …) was therefore invisible to live tracking.
 *
 * ONLY for outgoing provider requests. The stored number keeps the user's
 * own spelling — mapping a response back onto the padded form is what stops
 * auto-apply from silently renaming their flight to the provider's spelling.
 */
export function toProviderFlightNumber(v: string | undefined | null): string | undefined {
  const normalized = normalizeFlightNumber(v);
  if (!normalized) return undefined;
  // Designator: 2-3 letters (incl. ICAO), or the letter+digit / digit+letter
  // IATA forms ("U2", "9W"). Anything unrecognised is passed through as-is.
  const m = normalized.match(/^([A-Z]{2,3}|[A-Z]\d|\d[A-Z])0*(\d{1,4})$/);
  if (!m) return normalized;
  return `${m[1]}${m[2]}`;
}

const normalizedFlightNumber = z
  .string()
  .nullable()
  .optional()
  // Preserve an explicit null (= clear the stored number); only normalise
  // actual strings. normalizeFlightNumber would collapse null to undefined,
  // which the update handler reads as "don't change".
  .transform((v) => (v === null ? null : normalizeFlightNumber(v)));

/**
 * The eight values of `Flight.specialType` — the ONE list.
 *
 * It is read twice and must stay one: `baseFlightSchema` below accepts these
 * on a write, and `flightQuerySchema` filters on them plus two answers that
 * are not a type at all — everything WITHOUT one (`standard`) and everything
 * WITH one (`special`). They were two literal arrays for a day, which is a
 * list that can only ever drift: a ninth type added to the writer and not to
 * the filter is a flight the logbook can store and never find again.
 *
 * Mirrored in `frontend/src/components/specialFlights/specialTypeMeta.ts`,
 * which carries the icon and colour for each — that pair is a convention,
 * checked by each side's own tests, like the other `shared/` mirrors.
 */
export const SPECIAL_FLIGHT_TYPES = [
  "sightseeing",
  "eclipse",
  "rocket_launch",
  "zerog",
  "aurora",
  "training",
  "ferry",
  "test",
] as const;

const baseFlightSchema = z.object({
  /** Private or business; omitted leaves the stored value as it is (spec 2026-11-22-private-business-purpose). */
  purpose: purposeField,
  airline: emptyStringToNull,
  airlineIata: z.string().max(4).nullable().optional(),
  airlineIcao: z.string().max(5).nullable().optional(),
  operatingAirline: emptyStringToNull,
  operatingAirlineIata: z.string().max(4).nullable().optional(),
  operatingAirlineIcao: z.string().max(5).nullable().optional(),
  isCodeshare: z.boolean().nullable().optional(),
  flightNumber: normalizedFlightNumber,
  callsign: z.string().nullable().optional(),
  aircraft: z.string().nullable().optional(),
  // One airframe, one key (forgejo#256): every write stores the normalised
  // mark, so "d-aixa" and "D-AIXA" are one hull (`shared/aircraftRegistration`).
  aircraftRegistration: z
    .string()
    .max(20)
    .nullable()
    .optional()
    .transform((v) => (v === undefined ? undefined : normalizeRegistration(v))),
  aircraftModeS: z.string().max(10).nullable().optional(),
  departure: z.object({
    icao: z.string().nullable().optional(),
    iata: z.string().nullable().optional(),
    name: z.string().nullable().optional(),
    lat: z.number().min(-90).max(90),
    lon: z.number().min(-180).max(180),
  }),
  arrival: z.object({
    icao: z.string().nullable().optional(),
    iata: z.string().nullable().optional(),
    name: z.string().nullable().optional(),
    lat: z.number().min(-90).max(90),
    lon: z.number().min(-180).max(180),
  }),
  // Canonical-UTC contract: clients send a local wall-clock string + an IANA
  // timezone. The server converts to a real UTC instant via fromZonedTime and
  // marks the row with depTimeSemantics='UTC'. Bulk imports (xlsx, CSV) that
  // only know the calendar date can opt into 'DATE_ONLY' semantics — the
  // server then accepts dep == arr (12:00 placeholder) and the frontend hides
  // the meaningless time component / falls back to a great-circle estimate
  // for duration. 'UNKNOWN' is for legacy / unresolvable rows.
  departureLocal: localDateTime.optional().nullable(),
  depTimezone: ianaTimezone
    .optional()
    .nullable()
    .describe(
      "IANA zone of the departure airport. Required whenever " +
        "departureLocal is set: a wall-clock time without a zone cannot be turned into " +
        "an instant. It may be OMITTED when departure carries an IATA or ICAO code, " +
        "because the server then reads the zone from the airport catalogue. A value " +
        "given here always wins over the catalogue, so a caller who knows better (a " +
        "historical flight from an airport that has since changed zone) can say so."
    ),
  arrivalLocal: localDateTime.optional().nullable(),
  arrTimezone: ianaTimezone
    .optional()
    .nullable()
    .describe(
      "IANA zone of the arrival airport. Required whenever " +
        "arrivalLocal is set: a wall-clock time without a zone cannot be turned into " +
        "an instant. It may be OMITTED when arrival carries an IATA or ICAO code, " +
        "because the server then reads the zone from the airport catalogue. A value " +
        "given here always wins over the catalogue, so a caller who knows better (a " +
        "historical flight from an airport that has since changed zone) can say so."
    ),
  departureFold: foldField,
  arrivalFold: foldField,
  depTimeSemantics: z
    .enum(["UTC", "DATE_ONLY", "UNKNOWN"])
    .optional()
    .describe(
      "`UTC`: a real instant (the default). `DATE_ONLY`: only the day is known; `departureLocal` may be a bare `YYYY-MM-DD`. `UNKNOWN`: legacy / unresolvable."
    ),
  arrTimeSemantics: z
    .enum(["UTC", "DATE_ONLY", "UNKNOWN"])
    .optional()
    .describe("As `depTimeSemantics`, for `arrivalLocal`."),
  datePrecision: z
    .enum(["year", "month"])
    .optional()
    .describe(
      "For an UNKNOWN-semantics historical entry: the date is known only to the YEAR " +
        "or the MONTH, and the wall clock sent is its placeholder (the 1st, 00:00). " +
        "Stored as dep_precision/arr_precision so no reading ever files the " +
        "placeholder on another day."
    ),
  actualDepartureLocal: localDateTime.optional().nullable(),
  actualDepartureTz: ianaTimezone
    .optional()
    .nullable()
    .describe(
      "IANA zone of the departure airport. Required whenever " +
        "actualDepartureLocal is set: a wall-clock time without a zone cannot be turned into " +
        "an instant. It may be OMITTED when departure carries an IATA or ICAO code, " +
        "because the server then reads the zone from the airport catalogue. A value " +
        "given here always wins over the catalogue, so a caller who knows better (a " +
        "historical flight from an airport that has since changed zone) can say so."
    ),
  actualArrivalLocal: localDateTime.optional().nullable(),
  actualArrivalTz: ianaTimezone
    .optional()
    .nullable()
    .describe(
      "IANA zone of the arrival airport. Required whenever " +
        "actualArrivalLocal is set: a wall-clock time without a zone cannot be turned into " +
        "an instant. It may be OMITTED when arrival carries an IATA or ICAO code, " +
        "because the server then reads the zone from the airport catalogue. A value " +
        "given here always wins over the catalogue, so a caller who knows better (a " +
        "historical flight from an airport that has since changed zone) can say so."
    ),
  // 'scheduled'/'flown' are HINTS only — the server derives the actual
  // temporal status from departureLocal/arrivalLocal (deriveFlightStatus,
  // shared/statusDerivation.ts; spec 2026-07-17-status-from-dates).
  // 'cancelled'/'historical'/'duplicated' are passthrough: always stored
  // verbatim, never overridden by derivation.
  status: z
    .enum(["scheduled", "flown", "cancelled", "historical", "duplicated"])
    .default("scheduled"),
  notes: z
    .string()
    .transform((v) => {
      // Loop until convergence so `<<script>foo<</script>>` cannot smuggle a
      // tag through a single pass of the strip.
      let out = v;
      let prev: string;
      do {
        prev = out;
        out = out.replace(/<[^>]*>/g, "");
      } while (out !== prev);
      return out;
    })
    .nullable()
    .optional(),
  price: z.number().min(0).nullable().optional(),
  // Any ISO 4217 alpha-3 code — validated only for shape, not against a
  // hard-coded allow-list, so users worldwide can record costs in their
  // local currency (INR, JPY, AUD, …). Intl.NumberFormat handles
  // formatting natively for every code it supports.
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/, "Must be a 3-letter ISO 4217 code (e.g. EUR, USD, INR)")
    .optional(),
  taxes: z.number().min(0).nullable().optional(),
  fees: z.number().min(0).nullable().optional(),
  // Nullable like seatClass below: the edit form offers a "(optional)" choice,
  // and clearing must be expressible on the wire. `undefined` means "don't
  // change" on update, `null` means "clear" — without the nullable, the clear
  // silently kept the old value while the UI showed it removed.
  category: z.enum(["business", "private", "vacation"]).nullable().optional(),
  seatClass: z.enum(["economy", "premium_economy", "business", "first"]).nullable().optional(),
  tags: z.array(z.string().max(40)).optional(),
  companions: z.array(z.string().max(100)).max(50).optional().default([]),
  // `.nullable()` at the use site, not in the shared validator: the flight
  // edit form must be able to CLEAR the receipt (null = clear, undefined =
  // leave alone). schemas/lodging.ts does the same on its own use site.
  receiptUrl: receiptUrlValidator.nullable(),
  // Provenance flag — primarily for bulk-import / AI-agent flows that want
  // to mark a row as 'bulk_import' so admins can later audit / re-process
  // them. Defaults to 'manual' in the route when omitted.
  /**
   * Set when the flight arrives from an import rather than the form. The
   * server derives the provenance key itself — what counts as "the same
   * flight" is a rule about the data, not something each client should
   * restate.
   */
  importBatchId: z.string().uuid().nullable().optional(),
  dataSource: z
    .enum([
      "manual",
      "email_import",
      "boarding_pass_scan",
      "historical_enrichment",
      "live_update",
      "api_lookup",
      "bulk_import",
      "imported_fr24",
      "imported_generic_csv",
      "imported_roundtrip",
      // Other flight trackers' exports (forgejo#311), one value per app.
      ...TRACKER_DATA_SOURCES,
    ])
    .optional(),
  // Boarding pass / email import fields
  seatNumber: z.string().max(10).nullable().optional(),
  boardingGroup: z.string().max(20).nullable().optional(),
  gate: z.string().max(20).nullable().optional(),
  terminal: z.string().max(20).nullable().optional(),
  bookingReference: z.string().max(20).nullable().optional(),
  ticketNumber: z.string().max(30).nullable().optional(),
  baggageAllowance: z.string().max(50).nullable().optional(),
  frequentFlyerNumber: z.string().max(30).nullable().optional(),
  bookingClassLetter: z.string().max(5).nullable().optional(),
  coPassengers: z.array(z.string().max(100)).max(50).optional(),
  // AeroDataBox extended fields (v1.5 importers)
  runwayDepartureTime: z.coerce.date().nullable().optional(),
  runwayArrivalTime: z.coerce.date().nullable().optional(),
  isCargo: z.boolean().nullable().optional(),
  aerodataboxLastUpdatedUtc: z.coerce.date().nullable().optional(),
  aerodataboxQualityTags: z.array(z.string().max(64)).max(20).optional().default([]),
  baggageBelt: z.string().max(20).nullable().optional(),
  checkInDesk: z.string().max(40).nullable().optional(),
  // When online check-in opens (forgejo#285); a bare `{local}` is read at the departure airport.
  ...onlineCheckInInputShape,
  // Special flights (Sonder-Flüge) — flight subtype, see schema.prisma
  specialType: z.enum(SPECIAL_FLIGHT_TYPES).nullable().optional(),
  eventLat: z.number().min(-90).max(90).nullable().optional(),
  eventLon: z.number().min(-180).max(180).nullable().optional(),
  eventLabel: z.string().max(120).nullable().optional(),
  patternLat: z.number().min(-90).max(90).nullable().optional(),
  patternLon: z.number().min(-180).max(180).nullable().optional(),
  specialData: z.record(z.string(), z.unknown()).nullable().optional(),
});

type LocalTzPair =
  | "departureLocal"
  | "depTimezone"
  | "arrivalLocal"
  | "arrTimezone"
  | "actualDepartureLocal"
  | "actualDepartureTz"
  | "actualArrivalLocal"
  | "actualArrivalTz";

const requirePairedTimezone = (
  data: Partial<Record<LocalTzPair, string | null | undefined>>,
  ctx: z.RefinementCtx
): void => {
  const pairs: Array<[LocalTzPair, LocalTzPair]> = [
    ["departureLocal", "depTimezone"],
    ["arrivalLocal", "arrTimezone"],
    ["actualDepartureLocal", "actualDepartureTz"],
    ["actualArrivalLocal", "actualArrivalTz"],
  ];
  for (const [localField, tzField] of pairs) {
    const local = data[localField];
    const tz = data[tzField];
    if (local && !tz) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `${tzField} is required when ${localField} is set`,
        path: [tzField],
      });
    }
  }
};

/**
 * Cross-field validations applied to BOTH create and update.
 *
 * 1. Chronological order — for any status where both departureLocal AND
 *    arrivalLocal are supplied (and the wall-clock strings parse), arrival
 *    must not precede departure. Previously only `flown` and `scheduled`
 *    were checked; v1.5.0-rc.3 extends this to `historical` because the
 *    Herbert UAT (issue #99) surfaced an ATL→MUC 1986 row with arr 8 h
 *    BEFORE dep that the handler had silently accepted. NULL `arrivalLocal`
 *    remains legal for `historical` (legitimate date-only bulk imports).
 *
 *    DATE_ONLY granularity (issue #106A): when either side is DATE_ONLY,
 *    the time component is a 12:00 placeholder that the server may shift
 *    via airport-timezone conversion (frontend sends "12:00 local" → CET
 *    becomes 10:00 UTC, WET becomes 12:00 UTC). A naïve string compare
 *    can flag a same-day round-trip as arr<dep purely from the TZ shift.
 *    Compare date-portion only when DATE_ONLY semantics are in play.
 *
 * 2. Status / time-axis sanity — `flown` and `historical` cannot have a
 *    departure in the future; both states mean the flight has already
 *    happened. `scheduled` past-dated rows are NOT rejected here (a
 *    legitimate edge case is a manually re-edited row whose flight has
 *    just departed) — the route handler logs them as a warning instead.
 */
const requireChronologicalOrder = (
  data: {
    departureLocal?: string | null;
    arrivalLocal?: string | null;
    depTimezone?: string | null;
    arrTimezone?: string | null;
    depTimeSemantics?: string | null;
    arrTimeSemantics?: string | null;
  },
  ctx: z.RefinementCtx
): void => {
  // The rule itself — including why a DATE_ONLY row is still compared by day
  // and a precise one by instant — lives in `shared/flightChronology.ts`.
  const problem = chronologyProblem(data);
  if (problem) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: problem.message,
      path: [problem.path],
    });
  }
};

/**
 * Refuse a wall-clock time that the spring-forward hour ate.
 *
 * MUC 30.03.2025 02:30 does not exist; the server answered 201 and stored
 * 00:30Z, and the detail page then showed 01:30 — an hour the user never
 * typed (SRV-TIMEZONE-GAP-001). A refusal is the only honest answer: the
 * server cannot know whether 02:30 meant 01:30 or 03:30.
 *
 * DATE_ONLY and UNKNOWN rows are exempt. Their clock component is a
 * placeholder the importer chose (12:00, or 00:00 for a year-only historical
 * row), and a handful of zones move their clocks AT midnight — Havana,
 * Santiago, Asunción — so an exempt-less rule would refuse a 1987 Havana
 * departure entered as a bare year. The default is UTC because that is what
 * both create paths write when the field is absent.
 */
const requireExistingWallClock = (
  data: Partial<Record<LocalTzPair, string | null | undefined>> & {
    depTimeSemantics?: string | null;
    arrTimeSemantics?: string | null;
  },
  ctx: z.RefinementCtx
): void => {
  const pairs: Array<[LocalTzPair, LocalTzPair, "depTimeSemantics" | "arrTimeSemantics"]> = [
    ["departureLocal", "depTimezone", "depTimeSemantics"],
    ["arrivalLocal", "arrTimezone", "arrTimeSemantics"],
    ["actualDepartureLocal", "actualDepartureTz", "depTimeSemantics"],
    ["actualArrivalLocal", "actualArrivalTz", "arrTimeSemantics"],
  ];
  for (const [localField, tzField, semanticsField] of pairs) {
    const local = data[localField];
    const tz = data[tzField];
    if (!local || !tz) continue;
    if ((data[semanticsField] ?? "UTC") !== "UTC") continue;
    if (wallClockExists(local, tz)) continue;
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `${local} does not exist in ${tz} — the clocks skip that hour on this day`,
      path: [localField],
    });
  }
};

const requireStatusTimeAxisSanity = (
  data: { status?: string; departureLocal?: string | null; depTimezone?: string | null },
  ctx: z.RefinementCtx
): void => {
  if (!data.departureLocal) return;
  if (
    (data.status === "historical" || data.status === "flown") &&
    departsInFuture(data.departureLocal, data.depTimezone)
  ) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `${data.status} flights cannot have a departureLocal in the future`,
      path: ["departureLocal"],
    });
  }
};

export const createFlightSchema = z.preprocess(
  dayOnlyToWallClock,
  baseFlightSchema
    // Create only (#355): an update moves a flight between trips through the
    // trip routes, whose ownership checks this schema cannot see.
    .extend({ tripId: z.string().uuid().nullable().optional() })
    .superRefine(requirePairedTimezone)
    .superRefine(requireExistingWallClock)
    .superRefine(requireChronologicalOrder)
    .superRefine(requireStatusTimeAxisSanity)
    .refine(
      (data) => {
        if (data.status === "historical" || data.status === "duplicated") return true;
        // `flown` and `scheduled` need both dep + arr times — historicals can
        // legitimately omit arrival (date-only bulk imports). Chronological
        // order itself is now handled in `requireChronologicalOrder` above.
        return Boolean(data.departureLocal && data.arrivalLocal);
      },
      {
        message: "Non-historical flights require both departureLocal and arrivalLocal",
        path: ["arrivalLocal"],
      }
    )
);

export const updateFlightSchema = z.preprocess(
  dayOnlyToWallClock,
  partialForUpdate(baseFlightSchema)
    // Update only: "these times are right" lifts the unconfirmed mark of a flight.
    .extend({ timeConfirmed: z.literal(true).optional() })
    .superRefine(requirePairedTimezone)
    .superRefine(requireExistingWallClock)
    .superRefine(requireChronologicalOrder)
    .superRefine(requireStatusTimeAxisSanity)
    .refine((data) => Object.keys(data).length > 0, {
      message: "At least one field must be provided for update",
    })
);

export const SPECIAL_TYPE_FILTER_NONE = "standard";
export const SPECIAL_TYPE_FILTER_ANY = "special";

/** The trip filter's two non-id answers: assigned to any trip, or to none. */
export const TRIP_FILTER_ANY = "with";
export const TRIP_FILTER_NONE = "without";

/**
 * What `GET /flights` can be ordered by.
 *
 * A whitelist, not a column name off the wire: `orderBy` reaches Prisma, and
 * a caller-chosen field would be a way to order by — and thereby probe —
 * columns the response never shows.
 *
 * `distance` is deliberately absent. The logbook draws a distance per row,
 * but it is a great-circle figure computed from the two ends; the only stored
 * distance is `routeDistance`, which is null on every flight without a tracked
 * route. Offering a sort that silently ranks by a mostly-empty column would be
 * a worse answer than not offering one.
 */
export const FLIGHT_SORT_FIELDS = [
  "departureTime",
  "airline",
  "status",
  "duration",
  "price",
  "route",
] as const;
export type FlightSortField = (typeof FLIGHT_SORT_FIELDS)[number];

export const flightQuerySchema = z.object({
  airline: z.union([z.string(), z.array(z.string())]).optional(),
  /**
   * Exact match on the `airline` column, which `airline` above is NOT: that
   * one is a `contains`, so picking "LOT" from a list of carriers would also
   * return the rows spelled "LOT Polish Airlines". Both spellings really occur
   * — they are two entries in the alias table of `shared/airlineNormalize.ts`
   * — so the facet list needs a filter that selects exactly the row group it
   * counted.
   */
  airlineExact: z.string().max(200).optional(),
  /**
   * Only the flights a frequent-flyer card counts — the link behind a card's
   * figures in Einstellungen → Bonusprogramme. Coverage is derived (airline
   * identity, countable status), so it is resolved to ids before paging; see
   * `services/loyalty/listFilters.ts`. Not this account's, or not a flight
   * card: 404 `LOYALTY_MEMBERSHIP_NOT_FOUND`.
   */
  membershipId: z.string().uuid().optional(),
  /**
   * Free text over the columns the logbook row actually shows: flight number,
   * carrier name and codes, both airport codes and both airport names. OR'ed,
   * case-insensitive.
   *
   * It exists because the page had no server-side search and therefore held
   * every flight in the browser to run one (`FlightsTablePage.tsx`, the
   * `limit=500` loop the beta audit of 2026-09-20 measured).
   */
  q: z.string().trim().min(1).max(100).optional(),
  /** A trip id, or `with` / `without` for "assigned to any trip" / "to none". */
  tripId: z
    .union([z.literal(TRIP_FILTER_ANY), z.literal(TRIP_FILTER_NONE), z.string().uuid()])
    .optional(),
  specialType: z
    .enum([...SPECIAL_FLIGHT_TYPES, SPECIAL_TYPE_FILTER_NONE, SPECIAL_TYPE_FILTER_ANY])
    .optional(),
  /** `true`: only flights whose times were never proven (zone completion, legacy mark). */
  timeUnconfirmed: z.enum(["true"]).optional(),
  /**
   * Calendar year and month of the departure, ON THE DEPARTURE AIRPORT'S
   * CLOCK.
   *
   * That is this project's one answer to "which day was that"
   * (`airportCalendarDay`, forgejo#46, pinned by
   * `stats.timeseriesLocalTime.test.ts`), and it is the answer the logbook
   * cell next to this filter already gives: `FlightRow` formats the date with
   * `flight.depTimezone`. So a departure from LAX at 18:00 on 31 December
   * 2023 — 02:00Z on 1 January — is filed under 2023, month 12, exactly as
   * the row prints it and exactly as `/stats` counts it.
   *
   * It is NOT the browser's clock, which is what the page used before the
   * filter reached the server: `new Date(...).getFullYear()` put that flight
   * in whichever year the READER happened to be standing in. And it is not
   * UTC either, which is what the first server-side version of this filter
   * shipped — same flight, wrong year, and disagreeing with the row beside it.
   *
   * `fromDate`/`toDate` remain UTC instants: they are a range on the time
   * axis, not a question about a calendar. These two are the question the
   * filter bar asks, so they are answered on the calendar the reader sees.
   *
   * Not a `where` clause — `services/stats/departureLocalDay.ts` says why.
   */
  year: z.coerce.number().int().min(1900).max(2999).optional(),
  month: z.coerce.number().int().min(1).max(12).optional(),
  sort: z.enum(FLIGHT_SORT_FIELDS).default("departureTime"),
  order: z.enum(["asc", "desc"]).default("desc"),
  flightNumber: z.string().optional(),
  departureAirport: z.string().optional(),
  arrivalAirport: z.string().optional(),
  fromDate: z.string().datetime().optional(),
  toDate: z.string().datetime().optional(),
  status: z
    .union([
      z.enum(["scheduled", "flown", "cancelled", "historical", "duplicated"]),
      z.array(z.enum(["scheduled", "flown", "cancelled", "historical", "duplicated"])),
    ])
    .optional(),
  category: z.enum(["business", "private", "vacation"]).optional(),
  tags: z.union([z.string(), z.array(z.string())]).optional(),
  minPrice: z.coerce.number().min(0).optional(),
  maxPrice: z.coerce.number().min(0).optional(),
  minRouteCount: z.coerce.number().min(1).max(100).optional(), // frontend-only; ignored server-side
  limit: z.coerce.number().min(1).default(100),
  offset: z.coerce.number().min(0).default(0),
  // ?all=true bypasses the 500-row cap and pagination so external API
  // consumers can sync the full row set in one request. Authentication
  // already scopes the query to the calling user's flights, so there's
  // no enumeration risk to gate behind beyond the existing auth check.
  all: z
    .string()
    .optional()
    .transform((v) => v === "true"),
  // Opt-in: leave the provider route and the enrichment history out of each
  // row (forgejo#338). Off by default — the Companion reads the full row.
  lean: z
    .string()
    .optional()
    .transform((v) => v === "1" || v === "true"),
});

export type CreateFlightInput = z.infer<typeof createFlightSchema>;
export type UpdateFlightInput = z.infer<typeof updateFlightSchema>;
export type FlightQueryInput = z.infer<typeof flightQuerySchema>;
