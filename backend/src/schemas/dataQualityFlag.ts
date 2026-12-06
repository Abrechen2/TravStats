import { z } from "./zod";
import { localDateValueSchema } from "../shared/time/wire";
import {
  TIME_FLAG_ENTITY_TYPES,
  TIME_FLAG_KINDS,
  timeFlagEntityTypeSchema,
  timeMigrationReasonSchema,
  timeMigrationTableSchema,
  timeParentTypeSchema,
  type TimeFlagEntityType,
} from "./timeMigration";
import {
  airportUnknownDetailsSchema,
  chronologyConflictDetailsSchema,
  duplicateCandidateDetailsSchema,
  ferryMatchDetailsSchema,
  surfaceSegmentDetailsSchema,
  flightNumberMissingDetailsSchema,
  tripEndMissingDetailsSchema,
  tripEntriesOutsideDetailsSchema,
} from "./dataQualityRecordChecks";
import { duplicateEvidenceSchema, findingActionSchema } from "./dataQualityFindings";

/**
 * The vocabulary of the data-quality inbox.
 *
 * Owner's decision, 2026-09-02 ("Unplausible Sachen markieren und in den
 * Posteingang", design §3.5): a record that contradicts itself is written, then
 * flagged, and the question is queued. It is never refused, and the flag never
 * changes a number.
 *
 * The wording rule that governs every string a user reads about a flag:
 * **a flag is a question, not a verdict.** A third-party geocoder does not get a
 * veto over the user's own data, so nothing here may be phrased as "this record
 * is wrong". The vocabulary is deliberately neutral — `kind` names what
 * DISAGREED, not who was right.
 *
 * `DataQualityFlag.entityType`, `.kind` and `.status` are plain string columns.
 * This file is the constraint, which is what lets a later check — a flight one,
 * a cruise one — arrive without a migration.
 */

/**
 * What a flag is about.
 *
 * `country` is not a row: `undated_country_evidence` is a finding about a
 * COUNTRY, not about any one house. One flag per country is the honest grain —
 * an undated house is perfectly normal, and a country resting on nothing else is
 * the finding. The records that proved it travel in `details.records`, so §3.4's
 * "one click away and editable" still holds.
 */
export { TIME_FLAG_ENTITY_TYPES, timeFlagEntityTypeSchema, type TimeFlagEntityType };

export const DATA_QUALITY_ENTITY_TYPES = [
  "lodging",
  "place",
  "country",
  /**
   * The account's home (residence + home airports). Not a row either: one
   * question per account, `entityId` the constant `HOME_FLAG_ENTITY_ID`.
   */
  "home",
  ...TIME_FLAG_ENTITY_TYPES,
  /**
   * A bus ride — raised by the record checks (forgejo#282) only. Not in the
   * time list because the time-model backfill never looked at buses.
   */
  "bus_journey",
  /** A ferry ride — the ferry match (spec 2026-10-25 C3) sits on it. */
  "ferry_journey",
] as const;

/** The one `entityId` a `home` flag carries — one question per account, not per period. */
export const HOME_FLAG_ENTITY_ID = "residence";
export const dataQualityEntityTypeSchema = z.enum(DATA_QUALITY_ENTITY_TYPES);
export type DataQualityEntityType = (typeof DATA_QUALITY_ENTITY_TYPES)[number];

/**
 * The entity types that ARE a row — everything except `country`.
 *
 * Kept apart from the full list because the distinction is load-bearing twice
 * over: a row has a name the user wrote and a page to edit it on, a country has
 * neither. See `flaggedRecordSchema` and `dataQualityFlagSubjectSchema`.
 */
export const DATA_QUALITY_RECORD_ENTITY_TYPES = ["lodging", "place"] as const;
export const dataQualityRecordEntityTypeSchema = z.enum(DATA_QUALITY_RECORD_ENTITY_TYPES);
export type DataQualityRecordEntityType = (typeof DATA_QUALITY_RECORD_ENTITY_TYPES)[number];

/** Which check fired. One member per check in `services/dataQuality/checks/`. */
export const DATA_QUALITY_FLAG_KINDS = [
  /** The geocoded country and the country written in the address text differ. */
  "address_country_mismatch",
  /** Every record naming this country carries no date at all. */
  "undated_country_evidence",
  /** A stay whose check-out precedes its check-in. */
  "stay_dates_reversed",
  /** The stored coordinates fall inside a different country than the one claimed. */
  "coordinates_outside_country",
  /** Time model: a stored time has no zone to be read in (no position, unresolved port). */
  "time_zone_unresolved",
  /** Time model: the day is kept, the time of day could not be established. */
  "time_precision_unknown",
  /** Time model: which calendar day a stored value names is not certain. */
  "time_day_ambiguous",
  /**
   * Home: a period migrated from the old one-airport shape — its residence is
   * the airport, unconfirmed ("Wohnort bestätigen und weitere Heimatflughäfen
   * wählen?"). Statistics measure from that airport until the user answers.
   */
  "home_residence_unconfirmed",
  /**
   * Records (forgejo#282): this row looks like a second copy of an earlier one
   * — same flight, train, bus, cruise or stay. Asked, never merged.
   */
  "duplicate_candidate",
  /** Records: this entry overlaps another that one traveller cannot also have taken. */
  "chronology_conflict",
  /** Records: a flight with a named carrier and no flight number. */
  "flight_number_missing",
  /** Records: a flight end whose airport code the catalogue does not know. */
  "airport_unknown",
  /** Records: a trip with a start, no end, and a start long past. */
  "trip_end_missing",
  /** Records: entries linked to a trip that fall outside the trip's days. */
  "trip_entries_outside",
  /**
   * A ferry ride on no trip, inside one trip's days (spec 2026-10-25 C3, the
   * contract's `ferryMatch`). Answered with `link`.
   */
  "ferry_match",
  /**
   * A flight that is a train or bus ride sold inside a flight booking (owner
   * ruling 2026-11-05). Answered with `convert`.
   */
  "surface_segment",
] as const;
export const dataQualityFlagKindSchema = z.enum(DATA_QUALITY_FLAG_KINDS);
export type DataQualityFlagKind = (typeof DATA_QUALITY_FLAG_KINDS)[number];

/**
 * `resolved` and `dismissed` are NOT two spellings of "done".
 *
 * - `resolved` — "I have corrected the data." A re-run therefore re-opens it if
 *   the contradiction is still there, because otherwise clicking the button
 *   would be a way of hiding a fault rather than fixing one.
 * - `dismissed` — "This is not wrong, stop asking." A re-run never re-opens it.
 *   This is the escape hatch for a check that is right about the disagreement
 *   and wrong about the conclusion.
 */
export const DATA_QUALITY_FLAG_STATUSES = ["open", "resolved", "dismissed"] as const;
export const dataQualityFlagStatusSchema = z.enum(DATA_QUALITY_FLAG_STATUSES);
export type DataQualityFlagStatus = (typeof DATA_QUALITY_FLAG_STATUSES)[number];

/**
 * A ROW a flag points at, in the shape the UI needs to link to it.
 *
 * `entityType` is deliberately narrower than the flag's own: a country is not a
 * row, and this shape's whole contract is that `label` is **display text the
 * user wrote**. A country would have to put its ISO code there, and then `label`
 * would mean a name here and a code there — which is exactly the ambiguity
 * `dataQualityFlagSubjectSchema` below exists to remove.
 */
export const flaggedRecordSchema = z.object({
  entityType: dataQualityRecordEntityTypeSchema,
  entityId: z.string(),
  /** What to call it on screen. The user's own text, never a code. */
  label: z.string(),
});
export type FlaggedRecord = z.infer<typeof flaggedRecordSchema>;

/**
 * What a flag is ABOUT, named so the inbox can render it without a second
 * request (design §3.4).
 *
 * Two shapes, not one with a field that means two things. A row carries `label`
 * — the user's own text, ready to print. A country carries `countryCode` and no
 * label at all, because the server cannot produce one: the name is localised,
 * and the server does not know the reader's language.
 *
 * The single-shape version of this had a `country` subject put "CZ" in `label`
 * with a comment saying the UI localises it. That made `label` sometimes a name
 * and sometimes a code, and the first consumer to read it generically printed
 * "CZ" as a hotel name would have been read. A comment cannot stop that; a
 * missing field can.
 */
export const dataQualityFlagSubjectSchema = z.discriminatedUnion("entityType", [
  z.object({
    entityType: z.literal("lodging"),
    entityId: z.string(),
    label: z.string(),
  }),
  z.object({
    entityType: z.literal("place"),
    entityId: z.string(),
    label: z.string(),
  }),
  z.object({
    entityType: z.literal("country"),
    /** ISO 3166-1 alpha-2. The identity AND the whole payload — a country has no name here. */
    countryCode: z.string(),
  }),
  /** The account's home. No label: the web names it ("Dein Zuhause") in the reader's language. */
  z.object({
    entityType: z.literal("home"),
    entityId: z.string(),
  }),
  /**
   * A row a time-model question is about. `label` is the row's own text (a
   * place's name, a stop's title, "FRA → JFK"); `parentId` is the record the
   * row is edited on — the place of a visit, the cruise of a port call, the
   * trip (or tour) of a stop or journal entry, the lodging of a stay — and
   * null where the row is its own page (a flight, a cruise, a trip, a profile).
   */
  z.object({
    entityType: timeFlagEntityTypeSchema,
    entityId: z.string(),
    label: z.string(),
    parentId: z.string().nullable(),
    /** What `parentId` names (`place`, `cruise`, `trip`, `tour`, `lodging`). */
    parentType: timeParentTypeSchema.nullable(),
    /** The trip the row belongs to; for a tour's stop, the tour's trip. */
    tripId: z.string().nullable(),
  }),
  /** A bus ride (record checks only) — the same row shape, its own page. */
  z.object({
    entityType: z.literal("bus_journey"),
    entityId: z.string(),
    label: z.string(),
    parentId: z.string().nullable(),
    parentType: timeParentTypeSchema.nullable(),
    tripId: z.string().nullable(),
  }),
  /** A ferry ride (ferry match only) — the same row shape, its own page. */
  z.object({
    entityType: z.literal("ferry_journey"),
    entityId: z.string(),
    label: z.string(),
    parentId: z.string().nullable(),
    parentType: timeParentTypeSchema.nullable(),
    tripId: z.string().nullable(),
  }),
]);
export type DataQualityFlagSubject = z.infer<typeof dataQualityFlagSubjectSchema>;

/**
 * What the geocoder said against what the address says.
 *
 * Both values travel, and neither is marked as the correct one — which is the
 * whole point. `addressCountryText` is the raw tail of the address so the user
 * can see what was read, not just what it was read as.
 */
export const addressCountryMismatchDetailsSchema = z.object({
  claimedCountryCode: z.string().nullable(),
  claimedCountryText: z.string().nullable(),
  addressCountryCode: z.string(),
  addressCountryText: z.string(),
  address: z.string(),
});

/** Which country, and every record that names it — all of them undated. */
export const undatedCountryEvidenceDetailsSchema = z.object({
  countryCode: z.string(),
  records: z.array(flaggedRecordSchema),
});

/**
 * Where the record says it is, against where its coordinates actually are.
 *
 * Both codes travel and neither is marked correct — the same trade the address
 * check makes. `lat`/`lon` come along so the user can see the point that was
 * tested rather than take the verdict on trust; a coordinate two degrees out is
 * a typo they will recognise instantly, and one that is right means the country
 * is what needs correcting.
 */
export const coordinatesOutsideCountryDetailsSchema = z.object({
  claimedCountryCode: z.string(),
  /** What the boundaries answered. Never null: an abstention is not a disagreement. */
  coordinateCountryCode: z.string(),
  lat: z.number(),
  lon: z.number(),
});

/** The offending stays of one lodging, with both dates as stored. */
export const stayDatesReversedDetailsSchema = z.object({
  stays: z.array(
    z.object({
      stayId: z.string(),
      checkIn: z.string(),
      checkOut: z.string(),
      times: z
        .object({
          checkIn: localDateValueSchema.nullable(),
          checkOut: localDateValueSchema.nullable(),
        })
        .optional()
        .describe(
          "The two days in the time model's shape; absent on a flag raised before it existed"
        ),
    })
  ),
});

/**
 * A time-model question: which table, and every value of the row the
 * backfill left open, with the value it kept. The legacy value travels too,
 * so the user sees what was stored rather than a verdict about it.
 */
export const timeQuestionDetailsSchema = z.object({
  table: timeMigrationTableSchema,
  fields: z.array(
    z.object({
      column: z.string(),
      reason: timeMigrationReasonSchema,
      legacyValue: z.string().nullable(),
      keptValue: z.string().nullable(),
      zone: z.string().nullable(),
    })
  ),
});
export type TimeQuestionDetails = z.infer<typeof timeQuestionDetailsSchema>;

/**
 * The home airports of the unconfirmed periods, oldest period first, each
 * once — what the question names ("bisher nur MUC, CGN").
 */
export const homeResidenceUnconfirmedDetailsSchema = z.object({
  airports: z.array(z.string()),
  periods: z.number().int().min(1),
});

/**
 * The `kind` → `details` pairing, stated once and enforced everywhere.
 *
 * This used to be a bare `z.union` of the three detail shapes, which validated
 * that `details` was SOME known shape and never that it was the shape `kind`
 * promises. `stay_dates_reversed` carrying an address-mismatch payload passed.
 * Nothing downstream could then switch on `kind` and read `details` as the
 * matching type without asserting something the payload did not say, so the
 * frontend grew three runtime guards to re-derive by hand what the schema had
 * thrown away.
 *
 * A discriminated union cannot be wrong about the pairing, which is what the
 * house rule ("Zod at every boundary") asks for here. The three variants are
 * declared once and reused by the view schema below, so the pairing has exactly
 * one home.
 *
 * **`kind` is NOT part of `details`.** It stays a sibling column, so nothing
 * about the stored jsonb changes — a discriminator written INTO the payload
 * would make every existing flag read as `updated` on the next sweep.
 */
const addressCountryMismatchPayload = z.object({
  kind: z.literal("address_country_mismatch"),
  details: addressCountryMismatchDetailsSchema,
});
const undatedCountryEvidencePayload = z.object({
  kind: z.literal("undated_country_evidence"),
  details: undatedCountryEvidenceDetailsSchema,
});
const stayDatesReversedPayload = z.object({
  kind: z.literal("stay_dates_reversed"),
  details: stayDatesReversedDetailsSchema,
});
const coordinatesOutsideCountryPayload = z.object({
  kind: z.literal("coordinates_outside_country"),
  details: coordinatesOutsideCountryDetailsSchema,
});
const timeZoneUnresolvedPayload = z.object({
  kind: z.literal("time_zone_unresolved"),
  details: timeQuestionDetailsSchema,
});
const timePrecisionUnknownPayload = z.object({
  kind: z.literal("time_precision_unknown"),
  details: timeQuestionDetailsSchema,
});
const timeDayAmbiguousPayload = z.object({
  kind: z.literal("time_day_ambiguous"),
  details: timeQuestionDetailsSchema,
});
const homeResidenceUnconfirmedPayload = z.object({
  kind: z.literal("home_residence_unconfirmed"),
  details: homeResidenceUnconfirmedDetailsSchema,
});
const duplicateCandidatePayload = z.object({
  kind: z.literal("duplicate_candidate"),
  details: duplicateCandidateDetailsSchema,
});
const chronologyConflictPayload = z.object({
  kind: z.literal("chronology_conflict"),
  details: chronologyConflictDetailsSchema,
});
const flightNumberMissingPayload = z.object({
  kind: z.literal("flight_number_missing"),
  details: flightNumberMissingDetailsSchema,
});
const airportUnknownPayload = z.object({
  kind: z.literal("airport_unknown"),
  details: airportUnknownDetailsSchema,
});
const tripEndMissingPayload = z.object({
  kind: z.literal("trip_end_missing"),
  details: tripEndMissingDetailsSchema,
});
const tripEntriesOutsidePayload = z.object({
  kind: z.literal("trip_entries_outside"),
  details: tripEntriesOutsideDetailsSchema,
});
const surfaceSegmentPayload = z.object({
  kind: z.literal("surface_segment"),
  details: surfaceSegmentDetailsSchema,
});
const ferryMatchPayload = z.object({
  kind: z.literal("ferry_match"),
  details: ferryMatchDetailsSchema,
});

/**
 * A `kind` with the `details` that kind implies, and nothing else.
 *
 * The boundary a stored row crosses on its way out: `flagService.toView` parses
 * `{kind, details}` through this, so a row whose two columns disagree is refused
 * where the data enters rather than shipped to a client that has to re-check it.
 */
export const dataQualityFlagPayloadSchema = z.discriminatedUnion("kind", [
  addressCountryMismatchPayload,
  undatedCountryEvidencePayload,
  stayDatesReversedPayload,
  coordinatesOutsideCountryPayload,
  timeZoneUnresolvedPayload,
  timePrecisionUnknownPayload,
  timeDayAmbiguousPayload,
  homeResidenceUnconfirmedPayload,
  duplicateCandidatePayload,
  chronologyConflictPayload,
  flightNumberMissingPayload,
  airportUnknownPayload,
  tripEndMissingPayload,
  tripEntriesOutsidePayload,
  ferryMatchPayload,
  surfaceSegmentPayload,
]);
export type DataQualityFlagPayload = z.infer<typeof dataQualityFlagPayloadSchema>;

/** Every detail shape, as a union. Only useful where `kind` is already known. */
export type DataQualityFlagDetails = DataQualityFlagPayload["details"];

/**
 * `DATA_QUALITY_FLAG_KINDS` and the union above are ONE list, checked as one.
 *
 * They are written twice because each has a job the other cannot do — the enum
 * is what `?kind=` filters on, the union is what `details` is validated against.
 * Two hand-kept lists drift, and this drift would be quiet in the worst way: a
 * kind added to the enum alone is filterable and unservable at the same time,
 * so the inbox would answer an empty list rather than an error. This line makes
 * that a compile failure in the file where the omission happened.
 */
type MutuallyAssignable<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const _kindsCoverEveryVariant: MutuallyAssignable<
  DataQualityFlagKind,
  DataQualityFlagPayload["kind"]
> = true;
void _kindsCoverEveryVariant;

/** The time kinds are the same list in both vocabularies. */
const _timeKindsAgree: MutuallyAssignable<
  (typeof TIME_FLAG_KINDS)[number],
  Extract<DataQualityFlagKind, `time_${string}`>
> = true;
void _timeKindsAgree;

/**
 * Everything a flag carries that does not depend on its `kind`.
 *
 * `subject` is the subject as it exists right now, so the inbox can name and
 * link it without a second request (design §3.4). A flag whose subject has been
 * deleted is not returned at all — there is nothing left to look at — and the
 * next run resolves it.
 */
const dataQualityFlagBase = z.object({
  id: z.string().uuid(),
  entityType: dataQualityEntityTypeSchema,
  entityId: z.string(),
  status: dataQualityFlagStatusSchema,
  subject: dataQualityFlagSubjectSchema,
  createdAt: z.string().datetime(),
  resolvedAt: z.string().datetime().nullable(),
  /**
   * Until when `POST /:id/undo` can take the last answer back (spec C3);
   * null when nothing can be undone — an open flag, an expired window, a merge.
   */
  undoUntil: z.string().datetime().nullable(),
  /** The kind-specific answers `POST /:id/resolve` takes for THIS flag. */
  actions: z.array(findingActionSchema),
  /**
   * Bumped by every write to the flag (evidence refreshed, answered, undone).
   * Send it back as `revision` with an answer to have it refused with
   * `staleFinding` if the finding moved since it was shown.
   */
  revision: z.number().int(),
});

/**
 * One kind's view: its payload, the shared fields, and `evidence` — the
 * contract's name for `details` (spec C3), an additive alias. For every kind
 * but `duplicate_candidate` it IS `details`.
 */
const view = <T extends z.ZodRawShape, E extends z.ZodTypeAny>(
  payload: z.ZodObject<T>,
  evidence: E
) => payload.merge(dataQualityFlagBase).extend({ evidence });

/** One flag as the API returns it. */
export const dataQualityFlagSchema = z.discriminatedUnion("kind", [
  view(addressCountryMismatchPayload, addressCountryMismatchDetailsSchema),
  view(undatedCountryEvidencePayload, undatedCountryEvidenceDetailsSchema),
  view(stayDatesReversedPayload, stayDatesReversedDetailsSchema),
  view(coordinatesOutsideCountryPayload, coordinatesOutsideCountryDetailsSchema),
  view(timeZoneUnresolvedPayload, timeQuestionDetailsSchema),
  view(timePrecisionUnknownPayload, timeQuestionDetailsSchema),
  view(timeDayAmbiguousPayload, timeQuestionDetailsSchema),
  view(homeResidenceUnconfirmedPayload, homeResidenceUnconfirmedDetailsSchema),
  view(duplicateCandidatePayload, duplicateEvidenceSchema),
  view(chronologyConflictPayload, chronologyConflictDetailsSchema),
  view(flightNumberMissingPayload, flightNumberMissingDetailsSchema),
  view(airportUnknownPayload, airportUnknownDetailsSchema),
  view(tripEndMissingPayload, tripEndMissingDetailsSchema),
  view(tripEntriesOutsidePayload, tripEntriesOutsideDetailsSchema),
  view(ferryMatchPayload, ferryMatchDetailsSchema),
  view(surfaceSegmentPayload, surfaceSegmentDetailsSchema),
]);
export type DataQualityFlagView = z.infer<typeof dataQualityFlagSchema>;

/**
 * `status` defaults to `open` because the inbox is a list of open questions.
 * `all` exists so a user can see what they already answered without a second
 * endpoint.
 */
export const listDataQualityFlagsQuerySchema = z.object({
  status: z.enum([...DATA_QUALITY_FLAG_STATUSES, "all"]).default("open"),
  kind: dataQualityFlagKindSchema.optional(),
});

export const dataQualityFlagIdParamSchema = z.object({
  id: z.string().uuid(),
});
