import { z } from "zod";
import type { PlanOperation, PlanState } from "./types";
const id = z.string().uuid();
const text = (n = 300) => z.string().trim().max(n);
export const daySchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((v) => {
    const d = new Date(v + "T12:00:00Z");
    return Number.isFinite(+d) && d.toISOString().slice(0, 10) === v;
  });
const day = daySchema.nullable();
const time = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
  .nullable();
const zone = text(100)
  .refine((v) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: v });
      return true;
    } catch {
      return false;
    }
  })
  .nullable();
const money = z.number().finite().min(0).max(1e9);
const currency = z.string().regex(/^[A-Z]{3}$/);
export const kindSchema = z.enum([
  "activity",
  "flight",
  "hotel",
  "rail",
  "bus",
  "ferry",
  "cruise",
  "rental",
  "transfer",
  "free",
]);
export const itemSchema = z
  .object({
    id,
    title: text(200).min(1),
    kind: kindSchema,
    day,
    time,
    duration: z.number().int().min(0).max(1440).nullable(),
    timezone: zone,
    place: text(200),
    note: text(1000),
    booked: z.boolean(),
    bookingId: id.nullable(),
    stationId: id.nullable().optional().default(null),
    execution: z.enum(["unconfirmed", "confirmed", "skipped", "cancelled"]),
    source: z
      .object({
        kind: text(40),
        id,
        version: text(100).optional(),
        bookingVersion: text(100).optional(),
        auxId: id.optional(),
        auxVersion: text(100).optional(),
        createdAux: z.boolean().optional(),
      })
      .nullable(),
  })
  .strict();
export const ideaSchema = z
  .object({
    id,
    title: text(200).min(1),
    category: text(40),
    priority: z.enum(["must", "optional", "maybe"]),
    note: text(1000),
    itemId: id.nullable(),
  })
  .strict();
export const bookingSchema = z
  .object({
    id,
    actualBookingId: id.nullable().optional().default(null),
    priceGroupId: id.nullable().optional().default(null),
    kind: kindSchema,
    title: text(200).min(1),
    reference: text(100).nullable(),
    provider: text(200),
    day,
    endDay: day,
    time,
    timezone: zone,
    arrivalDay: day.optional().default(null),
    arrivalTime: time.optional().default(null),
    arrivalTimezone: zone.optional().default(null),
    originPlace: text(200).optional().default(""),
    overnight: z.boolean().optional().default(false),
    amount: money.nullable(),
    paid: money,
    currency,
    place: text(200),
    city: text(200).optional().default(""),
    country: text(200).optional().default(""),
    address: text(300).optional().default(""),
    documentIds: z.array(id).max(10),
    source: text(200),
    details: z.record(z.string(), z.unknown()),
    placeholder: z.boolean().optional().default(false),
    estimate: z.object({ amount: money, currency }).strict().nullable().optional().default(null),
    stageId: id.nullable().optional().default(null),
  })
  .strict()
  .refine((v) => v.amount === null || v.paid <= v.amount, { message: "Paid amount exceeds total" })
  .refine((v) => !v.day || !v.endDay || v.endDay >= v.day, { message: "End precedes start" });
export const transferSchema = z
  .object({
    id,
    fromId: id,
    toId: id,
    status: z.enum(["open", "organized", "conscious"]),
    mode: text(100),
    note: text(1000),
    duration: z.number().int().min(0).max(1440).nullable(),
    buffer: z.number().int().min(0).max(720),
    fingerprint: text(2000).nullable(),
  })
  .strict();
export const packingSchema = z
  .object({
    // Not a uuid: the list is the trip's, and the Companion names its own items (forgejo#398).
    id: z.string().trim().min(1).max(64),
    label: text(120).min(1),
    category: text(40),
    quantity: z.number().int().min(1).max(100),
    packed: z.boolean(),
    scope: z.enum(["personal", "shared"]),
    note: text(1000),
    manual: z.boolean(),
    /**
     * Personal item: whose it is (visible to that member only; null = the owner's, as every
     * item was before members). Shared item: who brings it, or null for nobody yet.
     */
    ownerMemberId: id.nullable().default(null),
  })
  .strict();
export const taskSchema = z
  .object({ id, title: text(200).min(1), due: day, done: z.boolean() })
  .strict();
export const costSchema = z
  .object({
    id,
    title: text(200).min(1),
    amount: money.nullable(),
    currency,
    paid: money,
    kind: z.enum(["estimate", "booked"]),
    /** Members the cost is split between; empty = not split (the trip total only). */
    splitMemberIds: z.array(id).max(20).default([]),
  })
  .strict()
  .refine((v) => v.amount === null || v.paid <= v.amount);
/** One member's private note on the plan; shown to that member only (spec §6.2). */
export const memberNoteSchema = z.object({ memberId: id, text: text(2000) }).strict();
export const decisionSchema = z
  .object({
    id: text(200).min(1),
    fingerprint: text(2000),
    choice: z.enum(["conscious", "dismissed"]),
    decidedAt: z.string().datetime(),
  })
  .strict();
export const forecastSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  timezone: text(100),
  source: z.string().url(),
  fetchedAt: z.string().datetime(),
  days: z
    .array(
      z.object({
        day: daySchema,
        min: z.number().nullable(),
        max: z.number().nullable(),
        rainProbability: z.number().min(0).max(100).nullable(),
        wind: z.number().min(0).nullable(),
      })
    )
    .max(16),
});
export const placeSchema = z
  .object({
    name: text(200).min(1),
    lat: z.number().min(-90).max(90),
    lon: z.number().min(-180).max(180),
    country: text(100).nullable(),
    zone,
    ref: z
      .object({ kind: z.enum(["port", "geo", "place"]), id: text(100).min(1) })
      .strict()
      .nullable(),
  })
  .strict();
export const nightCandidateSchema = z
  .object({
    id,
    title: text(200).min(1),
    place: placeSchema.nullable(),
    url: z.string().url().max(500).nullable(),
    note: text(1000),
  })
  .strict();
export const nightSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("booked"), bookingId: id }).strict(),
  z.object({ kind: z.literal("idea"), candidates: z.array(nightCandidateSchema).max(10) }).strict(),
  z.object({ kind: z.literal("pitch") }).strict(),
  z.object({ kind: z.literal("spontaneous") }).strict(),
  z.object({ kind: z.literal("onboard") }).strict(),
]);
export const stationSchema = z
  .object({
    id,
    title: text(200).min(1),
    place: placeSchema,
    nights: z.number().int().min(0).max(60),
    pinnedDay: day,
    night: nightSchema,
    note: text(1000),
  })
  .strict();
export const stageSchema = z
  .object({
    id,
    fromStationId: id,
    toStationId: id,
    mode: z.enum(["drive", "ferry", "rail", "flight", "other"]),
    departDay: day,
    departTime: time,
    durationMinutes: z.number().int().min(0).max(14400).nullable(),
    distanceKm: z.number().finite().min(0).max(40000).nullable(),
    metricsSource: z.enum(["routed", "straight", "user", "booking"]).nullable(),
    fallbackReason: text(200).nullable(),
    bookingId: id.nullable(),
    overnight: z.boolean(),
    note: text(1000),
  })
  .strict();
export const variantSchema = z
  .object({
    id,
    name: text(60).min(1),
    stations: z.array(stationSchema).max(60),
    stages: z.array(stageSchema).max(80),
  })
  .strict();
export const vehicleSchema = z
  .object({
    kind: z.enum(["motorhome", "campervan", "caravan", "car", "motorcycle", "bicycle", "other"]),
    lengthM: z.number().finite().min(0).max(30).nullable(),
    consumptionPer100: z.number().finite().min(0).max(100).nullable(),
    fuelPrice: money.nullable(),
    fuelCurrency: currency.nullable(),
    maxDriveMinutesPerDay: z.number().finite().int().min(30).max(1440).nullable().optional(),
    maxDriveKmPerDay: z.number().finite().min(20).max(3000).nullable().optional(),
  })
  .strict();
export const stationWeatherSchema = z
  .object({
    stationId: id,
    kind: z.enum(["forecast", "climate"]),
    source: text(300),
    fetchedAt: z.string().datetime(),
    window: text(100).nullable(),
    days: z
      .array(
        z
          .object({
            day: daySchema,
            min: z.number().nullable(),
            max: z.number().nullable(),
            rainProbability: z.number().min(0).max(100).nullable(),
            precipitationMm: z.number().min(0).nullable(),
          })
          .strict()
      )
      .max(366),
  })
  .strict();
/** How the trip is travelled; null = not chosen. Additive: a stored plan without it reads null. */
export const tripTypeSchema = z.enum(["motorhome", "flight_hotel", "cruise", "other"]).nullable();
const MAX_STATE_BYTES = 1024 * 1024;
export const settingsSchema = z
  .object({
    destination: text(200),
    startDay: day,
    endDay: day,
    timezone: zone,
    latitude: z.number().min(-90).max(90).nullable(),
    longitude: z.number().min(-180).max(180).nullable(),
    travelers: z.number().int().min(1).max(100),
    pace: z.enum(["relaxed", "balanced", "busy"]),
    budget: money.nullable(),
    currency,
    freeDays: z.array(daySchema).max(366),
    openNights: z.array(daySchema).max(366),
    ai: z.object({ enabled: z.boolean(), policy: z.enum(["local_only", "cloud_allowed"]) }),
    packingProfile: z.object({
      washing: z.enum(["unknown", "yes", "no"]),
      luggage: z.enum(["unknown", "cabin", "checked"]),
    }),
    tripType: tripTypeSchema,
  })
  .strict();
/**
 * A station handed over to the logbook (spec §5.9, C1). `created` lists only what the PLAN made,
 * each with the fingerprint it had when written: withdrawal deletes a record only while it still
 * has that fingerprint, so anything the user touched since stays. A stop the phone appended
 * ("Tonight here") is linked with no `created` entry and is never deleted by the plan.
 */
export const stationLinkSchema = z
  .object({
    stationId: id,
    tripStopId: id,
    created: z
      .array(
        z
          .object({
            kind: z.enum(["stop", "stay", "lodging", "ferry"]),
            id,
            version: text(400),
          })
          .strict()
      )
      .max(8)
      .default([]),
  })
  .strict();
export const stateSchema = settingsSchema
  .extend({
    version: z.literal(2),
    tripType: tripTypeSchema.default(null),
    shape: z.enum(["stay", "route"]),
    creationHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable()
      .optional()
      .default(null),
    status: z.enum(["planning", "ready", "archived"]),
    handoverRevision: z.number().int().nullable(),
    items: z.array(itemSchema).max(500),
    ideas: z.array(ideaSchema).max(200),
    bookings: z.array(bookingSchema).max(200),
    transfers: z.array(transferSchema).max(200),
    packing: z.array(packingSchema).max(200),
    tasks: z.array(taskSchema).max(200),
    costs: z.array(costSchema).max(200),
    memberNotes: z.array(memberNoteSchema).max(20).default([]),
    decisions: z.array(decisionSchema).max(500),
    forecast: forecastSchema.nullable(),
    stations: z.array(stationSchema).max(60),
    stages: z.array(stageSchema).max(80),
    variants: z.array(variantSchema).max(3),
    activeVariantName: text(60).min(1),
    vehicle: vehicleSchema.nullable(),
    roadtripId: id.nullable(),
    // Kept for the stations of every route (active + up to 3 variants, 60 each).
    stationLinks: z.array(stationLinkSchema).max(240),
    stationWeather: z.array(stationWeatherSchema).max(240),
  })
  .refine((v) => !v.startDay || !v.endDay || v.startDay <= v.endDay, {
    message: "End precedes start",
  })
  .refine(
    (v) => !v.startDay || !v.endDay || Date.parse(v.endDay) - Date.parse(v.startDay) <= 366 * 864e5,
    { message: "Plan exceeds one year" }
  )
  .superRefine((v, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: z.ZodIssueCode.custom, path, message });
    const bookingIds = new Set(v.bookings.map((b) => b.id));
    const checkRoute = (
      where: (string | number)[],
      stations: typeof v.stations,
      stages: typeof v.stages
    ) => {
      const stationIds = new Set(stations.map((s) => s.id));
      if (stationIds.size !== stations.length) issue(where, "Duplicate station id");
      stations.forEach((s, i) => {
        if (s.night.kind === "booked" && !bookingIds.has(s.night.bookingId))
          issue([...where, "stations", i, "night", "bookingId"], "Unknown booking");
      });
      stages.forEach((g, i) => {
        if (!stationIds.has(g.fromStationId))
          issue([...where, "stages", i, "fromStationId"], "Unknown station");
        if (!stationIds.has(g.toStationId))
          issue([...where, "stages", i, "toStationId"], "Unknown station");
        if (g.bookingId && !bookingIds.has(g.bookingId))
          issue([...where, "stages", i, "bookingId"], "Unknown booking");
      });
    };
    checkRoute([], v.stations, v.stages);
    v.variants.forEach((variant, i) =>
      checkRoute(["variants", i], variant.stations, variant.stages)
    );
    const stationIds = new Set(v.stations.map((s) => s.id));
    v.items.forEach((item, i) => {
      if (item.stationId && !stationIds.has(item.stationId))
        issue(["items", i, "stationId"], "Unknown station");
    });
    const routeStationIds = new Set([
      ...stationIds,
      ...v.variants.flatMap((variant) => variant.stations.map((s) => s.id)),
    ]);
    v.stationLinks.forEach((link, i) => {
      if (!routeStationIds.has(link.stationId))
        issue(["stationLinks", i, "stationId"], "Unknown station");
    });
    if (Buffer.byteLength(JSON.stringify(v)) > MAX_STATE_BYTES)
      issue([], "Plan state exceeds 1 MiB");
  });
export const collectionSchemas = {
  items: itemSchema,
  ideas: ideaSchema,
  bookings: bookingSchema,
  transfers: transferSchema,
  packing: packingSchema,
  tasks: taskSchema,
  costs: costSchema,
  stations: stationSchema,
  stages: stageSchema,
};
const singleOperations = [
  z.object({ type: z.literal("refresh_existing") }).strict(),
  z.object({ type: z.literal("link_actual"), id, sourceId: id }).strict(),
  z
    .object({
      type: z.literal("settings"),
      values: settingsSchema.partial(),
      name: text(200).min(1).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("upsert"),
      collection: z.enum([
        "items",
        "ideas",
        "bookings",
        "transfers",
        "packing",
        "tasks",
        "costs",
        "stations",
        "stages",
      ]),
      value: z.record(z.string(), z.unknown()),
    })
    .strict(),
  z
    .object({
      type: z.literal("remove"),
      collection: z.enum([
        "items",
        "ideas",
        "bookings",
        "transfers",
        "packing",
        "tasks",
        "costs",
        "stations",
        "stages",
      ]),
      // Not a uuid for a packing item: the Companion names its own (forgejo#398).
      id: z.string().trim().min(1).max(64),
    })
    .strict(),
  z
    .object({
      type: z.literal("route_settings"),
      shape: z.enum(["stay", "route"]).optional(),
      vehicle: vehicleSchema.nullable().optional(),
    })
    .strict(),
  z
    .object({ type: z.literal("move_station"), id, toIndex: z.number().int().min(0).max(59) })
    .strict(),
  z
    .object({
      type: z.literal("stage_metrics"),
      stageId: id,
      mode: z.enum(["drive", "ferry", "rail", "flight", "other"]),
      distanceKm: z.number().min(0).max(100000).nullable(),
      durationMinutes: z.number().int().min(0).max(100000).nullable(),
      metricsSource: z.enum(["routed", "straight", "user", "booking"]).nullable(),
      fallbackReason: text(60).nullable(),
      fromCoord: z
        .object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) })
        .strict(),
      toCoord: z
        .object({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) })
        .strict(),
    })
    .strict(),
  z
    .object({ type: z.literal("create_variant"), name: text(60).min(1), copyActive: z.boolean() })
    .strict(),
  z.object({ type: z.literal("activate_variant"), variantId: id }).strict(),
  z.object({ type: z.literal("remove_variant"), variantId: id }).strict(),
  z.object({ type: z.literal("rename_variant"), variantId: id, name: text(60).min(1) }).strict(),
  z
    .object({
      type: z.literal("station_night"),
      stationId: id,
      night: nightSchema,
      place: placeSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("replace_placeholder"),
      placeholderId: id,
      value: z.record(z.string(), z.unknown()),
    })
    .strict(),
  z.object({ type: z.literal("decision"), value: decisionSchema }).strict(),
  z
    .object({
      type: z.literal("assign_idea"),
      ideaId: id,
      day,
      time,
      duration: z.number().int().min(0).max(1440).nullable(),
    })
    .strict(),
  z.object({ type: z.literal("handover") }).strict(),
  z.object({ type: z.literal("member_note"), text: text(2000) }).strict(),
  z.object({ type: z.literal("station_handover"), stationId: id }).strict(),
  z.object({ type: z.literal("station_withdraw"), stationId: id }).strict(),
  z.object({ type: z.literal("execution"), id, execution: itemSchema.shape.execution }).strict(),
  z.object({ type: z.literal("undo"), mutationId: id }).strict(),
  z.object({ type: z.literal("proposal"), proposalId: id }).strict(),
] as const;
/** A batch inside a batch parses (so it can be refused with its own code) but is never applied. */
const nestedBatchSchema = z
  .object({
    type: z.literal("batch"),
    // Typed as a plan operation list for the caller; the store refuses it before it is read.
    operations: z.array(z.unknown()) as unknown as z.ZodType<PlanOperation[]>,
  })
  .strict();
export const BATCH_MAX_OPERATIONS = 10;
const operationSchema = z.discriminatedUnion("type", [
  ...singleOperations,
  z
    .object({
      type: z.literal("batch"),
      operations: z
        .array(z.discriminatedUnion("type", [...singleOperations, nestedBatchSchema]))
        .min(1)
        .max(BATCH_MAX_OPERATIONS),
    })
    .strict(),
]);
export const writeSchema = z
  .object({
    clientRef: id,
    baseRevision: z.number().int().min(1),
    basePackingRev: z.number().int().min(0).optional(),
    operation: operationSchema,
  })
  .strict();
export const createPlanSchema = z
  .object({
    name: text(200).min(1),
    tripId: id.optional(),
    clientRef: id,
    settings: settingsSchema.partial().default({}),
  })
  .strict();
export const proposalContentSchema = z
  .object({
    summary: text(1000).min(1),
    ideas: z
      .array(z.object({ title: text(200).min(1), note: text(1000), category: text(40) }).strict())
      .max(10)
      .optional()
      .default([]),
    assumptions: z.array(text(300)).max(10),
    changes: z.array(z.object({ id, day, time, reason: text(300) }).strict()).max(20),
  })
  .strict()
  .refine((p) => p.changes.length > 0 || p.ideas.length > 0);
export function emptyState(): PlanState {
  return {
    version: 2,
    shape: "stay",
    creationHash: null,
    destination: "",
    startDay: null,
    endDay: null,
    timezone: null,
    latitude: null,
    longitude: null,
    travelers: 1,
    pace: "balanced",
    budget: null,
    currency: "EUR",
    freeDays: [],
    openNights: [],
    status: "planning",
    handoverRevision: null,
    ai: { enabled: false, policy: "local_only" },
    packingProfile: { washing: "unknown", luggage: "unknown" },
    tripType: null,
    items: [],
    ideas: [],
    bookings: [],
    transfers: [],
    packing: [],
    tasks: [],
    costs: [],
    memberNotes: [],
    decisions: [],
    forecast: null,
    stations: [],
    stages: [],
    variants: [],
    activeVariantName: "A",
    vehicle: null,
    roadtripId: null,
    stationLinks: [],
    stationWeather: [],
  };
}
