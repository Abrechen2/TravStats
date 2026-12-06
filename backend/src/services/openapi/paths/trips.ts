/**
 * Trip endpoints.
 *
 * A trip is the container everything else can point at: flights, cruises,
 * lodging stays and place visits all carry an optional `tripId`. What lives ON
 * the trip is only what belongs to no single domain — its own stops, its diary,
 * its photos, and the bookings that paid for several things at once.
 *
 * Two families here are not CRUD, and are documented as such: `detect` proposes
 * trips from flights the user already has, and `cleanup` finds trips too small
 * to be worth keeping. Both only report; neither writes without a second call.
 */

import { z } from "zod";

import { registry } from "../registry";
import { documentIdsBodySchema } from "../../../schemas/document";
import { photoFileQuerySchema } from "../../../schemas/photoVariant";
import { captureFieldsSchema } from "../../photos/captureFields";
import {
  errorContent,
  photoConversionUnavailable,
  photoUnreadable,
  tripJournalEntryResponse,
  tripPhotoResponse,
  tripResponse,
  tripStopResponse,
  timeRefused,
} from "./shared";
import { weatherOutcome } from "./openData";
import { daysUntilField, todayField } from "../entryDayFields";
import {
  listTripPhotosQuerySchema,
  tripPhotoUploadFieldsSchema,
  updateTripPhotoSchema,
} from "../../../schemas/tripPhoto";
import {
  createTripSchema,
  updateTripSchema,
  assignFlightsSchema,
  createStopSchema,
  updateStopSchema,
  createJournalSchema,
  updateJournalSchema,
} from "../../../schemas/trip";

const tripCreateInput = registry.register(
  "TripCreateInput",
  createTripSchema.openapi("TripCreateInput")
);
const tripUpdateInput = registry.register(
  "TripUpdateInput",
  updateTripSchema.openapi("TripUpdateInput")
);
const stopCreateInput = registry.register(
  "TripStopCreateInput",
  createStopSchema.openapi("TripStopCreateInput")
);
const stopUpdateInput = registry.register(
  "TripStopUpdateInput",
  updateStopSchema.openapi("TripStopUpdateInput")
);
const journalCreateInput = registry.register(
  "TripJournalCreateInput",
  createJournalSchema.openapi("TripJournalCreateInput")
);
const journalUpdateInput = registry.register(
  "TripJournalUpdateInput",
  updateJournalSchema.openapi("TripJournalUpdateInput")
);

const tripCostSuperlative = registry.register(
  "TripCostSuperlative",
  z
    .object({
      tripId: z.string().uuid(),
      name: z.string(),
      amount: z
        .number()
        .describe(
          "The money actually spent, in the trip's own dominant currency — " +
            "never a converted figure. Only the ORDER the trips are compared " +
            "in uses the base-currency amount; the label never does."
        ),
      currency: z.string(),
      excluded: z.object({
        count: z.number().int(),
        reason: z.literal("unconvertible"),
      }),
    })
    .describe(
      "Ranked on each trip's total FX base-currency amount across all its " +
        "cost sources in the domains the user sees — switched on, and not hidden " +
        "behind the instance's beta switch; `TripCost` and /stats/travel-account " +
        "apply the same gate. Computed over every trip the user has — never the " +
        "500-trip / 200-row caps `GET /trips` applies to the list itself. A " +
        "trip carrying any cost item with no FX snapshot (no currency, no " +
        "date, or a failed rate lookup) leaves the comparison rather than " +
        "being ranked on a partial sum; `excluded.count` says how many."
    )
    .openapi("TripCostSuperlative")
);

/** A trip's own cost — the server's figure, which clients show and never re-add (forgejo#274). */
const tripCost = registry.register(
  "TripCost",
  z
    .object({
      spendByCurrency: z
        .record(z.string(), z.number())
        .describe("Amounts by the currency they were paid in, NEVER summed across currencies."),
      unpricedEntries: z
        .number()
        .int()
        .describe(
          "Entries with no usable price (none recorded on them or their booking, or an " +
            "amount without a currency). Above 0 the spend is a lower bound, not the total."
        ),
    })
    .describe(
      "The server's one trip-cost rule (shared/tripCost.ts): a booking price once and " +
        "all-in, else each entry's own price (a flight's with taxes and fees); train " +
        "rides, rentals (the invoice, else the booked price — never a deposit) and trip " +
        "expenses included; cancelled entries out. Rows of a domain the user does not " +
        "see (switched off, or behind the instance's beta switch) are left out."
    )
    .openapi("TripCost")
);

const tripId = z.object({ id: z.string().uuid() });
const deleted = { description: "Deleted" };
const notFound = { description: "Not found", content: errorContent };
const badInput = { description: "Invalid input", content: errorContent };

/**
 * The list item carries the relation counts a card or a list row needs, so
 * a client showing N trips does not fetch N detail pages to learn how many
 * sections each has (forgejo#90 — the Companion paid exactly that N+1).
 */
/** "Tag N von M" on the traveller's wall (ADR 0004 §9): display only, never a status input. */
export const tripTravelDay = z
  .object({
    n: z
      .number()
      .int()
      .min(1)
      .describe("The day of the trip today, 1..m; may jump or step back at a date line"),
    m: z.number().int().min(1).describe("Calendar days of the stored span"),
    today: z.string().describe("The date on the wall where the person is, `YYYY-MM-DD`"),
    zone: z.string().describe("The zone that date was read in"),
  })
  .nullable()
  .describe(
    "Null unless the trip is under way on the traveller's calendar. The optional request header " +
      "`X-Client-Zone` (the device's zone now) sets the zone for this response only."
  );

/** Whether the UI offers the travel-local re-cut (or its undo) for this trip. */
export const tripDayRule = z
  .object({
    recut: z.boolean().describe("A re-cut span is applied to this trip: offer undo"),
    startsBeforeCutover: z
      .boolean()
      .describe("The trip starts before the account's cutover: offer the re-cut"),
  })
  .describe("ADR 0004 §8; additive");

const tripListItem = tripResponse.extend({
  travelDay: tripTravelDay,
  totalDistanceKm: z
    .number()
    .nullable()
    .describe(
      "Same figure as `GET /trips/{id}` (sum of the modes' rounded km); null when no mode has a measured leg"
    ),
  daysUntil: daysUntilField,
  dayRule: tripDayRule,
  _count: z.object({
    flights: z.number().int(),
    cruises: z.number().int(),
    lodgingStays: z.number().int(),
    routes: z.number().int().describe("Tour sections — the rows served by GET /trips/{id}/routes"),
    photos: z
      .number()
      .int()
      .describe(
        "Trip photos — the rows served by GET /trips/{id}/photos, linked and imported alike"
      ),
    railJourneys: z.number().int().describe("Linked train rides"),
    busJourneys: z.number().int().describe("Linked bus rides"),
    rentalBookings: z.number().int().describe("Linked rental cars, a cancelled one excluded"),
    roadtrips: z.number().int().describe("Tour sections of kind roadtrip — a subset of `routes`"),
  }),
  cost: tripCost.optional().describe("Present only when `includeInsights=true` was passed."),
});

const stopBody = z.object({ stop: tripStopResponse });
const entryBody = z.object({
  entry: tripJournalEntryResponse,
  weatherOutcome: weatherOutcome
    .optional()
    .describe("Absent when an edit needed no weather lookup (same day, weather stored)"),
});

registry.registerPath({
  method: "get",
  path: "/trips",
  summary: "List trips",
  description:
    "Newest first, capped at 500 unless `limit`/`offset` page through the rest. " +
    "`q` (case-insensitive over name, labels, description, notes, tags, companions, " +
    "countries), `status` and `category` filter on the server; any of them, `limit` " +
    "or `offset` also adds `facets` (counts per status and category under `q`). " +
    "A caller that sends none of these gets the list it always got. Each trip carries its bookings, up to 200 " +
    "flights, cruises and stays each, and `_count` with the size of every " +
    "linked collection including tour sections (`routes`) and photos (`photos`). " +
    "`includeInsights=true` additionally runs an UNCAPPED cost comparison over " +
    "every trip the user has and returns `mostExpensiveTrip` and each trip's " +
    "`cost`, both from one rule and one load — not derivable " +
    "from the (capped) `trips` array above, so callers that need the true " +
    "cross-trip superlative ask for it explicitly rather than every caller of " +
    "this endpoint paying for it.",
  tags: ["Trips"],
  request: {
    query: z.object({
      includeInsights: z
        .enum(["true", "false"])
        .optional()
        .describe("Adds `mostExpensiveTrip` and each trip's `cost`. Default false."),
      q: z.string().max(200).optional().describe("Case-insensitive text search."),
      status: z.enum(["planned", "in_progress", "completed"]).optional(),
      category: z.enum(["vacation", "business", "weekend", "family", "other"]).optional(),
      limit: z.string().optional().describe("Page size, 1..500. Default 500."),
      offset: z.string().optional().describe("Rows to skip (newest first). Default 0."),
    }),
  },
  responses: {
    200: {
      description: "Trips",
      content: {
        "application/json": {
          schema: z.object({
            today: todayField,
            trips: z.array(tripListItem),
            total: z.number().int().describe("Trips matching the filters, across all pages."),
            truncated: z.boolean().describe("True when more matching trips follow this page."),
            facets: z
              .object({
                status: z.record(z.string(), z.number().int()),
                category: z.record(z.string(), z.number().int()),
              })
              .optional()
              .describe("Present only when q/status/category/limit/offset was passed."),
            mostExpensiveTrip: tripCostSuperlative
              .nullable()
              .optional()
              .describe("Present only when `includeInsights=true` was passed."),
          }),
        },
      },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/trips/entry-suggestions",
  summary: "Suggestions for the trip form's origin and destination labels",
  description:
    "`origins` is the requesting user's current home airport, named as a reader names it " +
    "(never the catalogue's municipality), or empty without one. `destinations` needs " +
    "`tripId`: the places the trip's stays, cruise end ports and outbound flights point at, " +
    "most frequent first, plus a country that two or more of those cities share. Flights " +
    "back to the home airport or to the trip's first departure airport are not destinations. " +
    "Suggestions only — nothing here is written.",
  tags: ["Trips"],
  request: {
    query: z.object({
      tripId: z.string().uuid().optional().describe("An own trip, for its destinations"),
    }),
  },
  responses: {
    200: {
      description: "Ranked suggestions; empty lists where there is nothing to offer",
      content: {
        "application/json": {
          schema: z.object({
            origins: z.array(z.string()),
            destinations: z.array(z.string()),
          }),
        },
      },
    },
    400: badInput,
    401: { description: "Missing or invalid token", content: errorContent },
    404: notFound,
    429: { description: "Rate limit exceeded", content: errorContent },
  },
});

registry.registerPath({
  method: "get",
  path: "/trips/journal-moods",
  summary: "Moods the user has written in their journal before",
  description:
    "Distinct moods of the requesting user's journal entries across all their trips, most " +
    "used first, then most recently written; at most eight. Suggestions only.",
  tags: ["Trips"],
  responses: {
    200: {
      description: "Ranked moods; empty when the journal has none",
      content: { "application/json": { schema: z.object({ moods: z.array(z.string()) }) } },
    },
    401: { description: "Missing or invalid token", content: errorContent },
    429: { description: "Rate limit exceeded", content: errorContent },
  },
});

registry.registerPath({
  method: "get",
  path: "/trips/{id}",
  summary: "Get a trip",
  description:
    "Answers `{ trip }`. Includes everything linked to it: flights, cruises with their ship, ports " +
    "and stops, lodging stays with their property, stops, diary entries and photos, " +
    "the trip's `cost` by the server's rule, and its distance: `totalDistanceKm` and " +
    "`distanceByMode`, over the legs each domain's counting rule counts. Both are additive; " +
    "a figure that cannot be derived is null, never 0.",
  tags: ["Trips"],
  request: { params: tripId },
  responses: {
    200: {
      description: "Trip",
      content: {
        "application/json": {
          schema: z.object({
            trip: tripResponse.extend({
              travelDay: tripTravelDay,
              dayRule: tripDayRule,
              cost: tripCost.nullable(),
              totalDistanceKm: z
                .number()
                .nullable()
                .describe("Sum of distanceByMode; null when no mode has a measured leg"),
              tally: z
                .object({
                  airports: z.number().int(),
                  ports: z.number().int(),
                  busStops: z.number().int(),
                })
                .describe(
                  "DISTINCT airports (flown or historical flights), ports called at (finished " +
                    "cruises, sea days excluded) and coach stops (completed rides) of the trip"
                ),
              distanceByMode: z
                .object({
                  flight: z.number().nullable(),
                  rail: z.number().nullable(),
                  bus: z.number().nullable(),
                  ferry: z.number().nullable(),
                  cruise: z.number().nullable(),
                  roadtrip: z.number().nullable().describe("Road legs only"),
                })
                .describe("Whole km per mode; null when the mode has no measured leg"),
            }),
          }),
        },
      },
    },
    404: notFound,
  },
});

registry.registerPath({
  method: "post",
  path: "/trips",
  summary: "Create a trip",
  tags: ["Trips"],
  request: {
    body: {
      content: { "application/json": { schema: tripCreateInput.and(documentIdsBodySchema) } },
      required: true,
    },
  },
  responses: {
    422: timeRefused,
    201: { description: "Created", content: { "application/json": { schema: tripResponse } } },
    400: badInput,
  },
});

registry.registerPath({
  method: "patch",
  path: "/trips/{id}",
  summary: "Update a trip",
  tags: ["Trips"],
  request: {
    params: tripId,
    body: { content: { "application/json": { schema: tripUpdateInput } }, required: true },
  },
  responses: {
    422: timeRefused,
    200: { description: "Updated", content: { "application/json": { schema: tripResponse } } },
    400: badInput,
    404: notFound,
  },
});

registry.registerPath({
  method: "delete",
  path: "/trips/{id}",
  summary: "Delete a trip",
  description:
    "The trip only. Flights, cruises and stays that pointed at it lose the link " +
    "and survive — deleting a trip is not a way to delete what happened on it.",
  tags: ["Trips"],
  request: { params: tripId },
  responses: { 204: deleted, 404: notFound },
});

registry.registerPath({
  method: "post",
  path: "/trips/{id}/flights",
  summary: "Assign flights to a trip",
  tags: ["Trips"],
  request: {
    params: tripId,
    body: { content: { "application/json": { schema: assignFlightsSchema } }, required: true },
  },
  responses: {
    200: { description: "Assigned", content: { "application/json": { schema: tripResponse } } },
    400: badInput,
    404: notFound,
  },
});

registry.registerPath({
  method: "post",
  path: "/trips/{id}/stops",
  summary: "Add a stop to a trip",
  description:
    "A stop is something that happened on the trip and belongs to no other domain " +
    "— a hike, a drive, a place worth naming. Flights, cruises and stays are " +
    "linked rather than repeated here.",
  tags: ["Trips"],
  request: {
    params: tripId,
    body: { content: { "application/json": { schema: stopCreateInput } }, required: true },
  },
  responses: {
    422: timeRefused,
    201: { description: "Created", content: { "application/json": { schema: stopBody } } },
    400: badInput,
    404: notFound,
  },
});

registry.registerPath({
  method: "patch",
  path: "/trips/{id}/stops/{stopId}",
  summary: "Update a stop",
  tags: ["Trips"],
  request: {
    params: z.object({ id: z.string().uuid(), stopId: z.string().uuid() }),
    body: { content: { "application/json": { schema: stopUpdateInput } }, required: true },
  },
  responses: {
    422: timeRefused,
    200: { description: "Updated", content: { "application/json": { schema: stopBody } } },
    400: badInput,
    404: notFound,
  },
});

registry.registerPath({
  method: "delete",
  path: "/trips/{id}/stops/{stopId}",
  summary: "Delete a stop",
  tags: ["Trips"],
  request: { params: z.object({ id: z.string().uuid(), stopId: z.string().uuid() }) },
  responses: { 204: deleted, 404: notFound },
});

registry.registerPath({
  method: "post",
  path: "/trips/{id}/journal",
  summary: "Add a diary entry",
  tags: ["Trips"],
  request: {
    params: tripId,
    body: { content: { "application/json": { schema: journalCreateInput } }, required: true },
  },
  responses: {
    422: timeRefused,
    201: { description: "Created", content: { "application/json": { schema: entryBody } } },
    400: badInput,
    404: notFound,
  },
});

registry.registerPath({
  method: "patch",
  path: "/trips/{id}/journal/{entryId}",
  summary: "Update a diary entry",
  tags: ["Trips"],
  request: {
    params: z.object({ id: z.string().uuid(), entryId: z.string().uuid() }),
    body: { content: { "application/json": { schema: journalUpdateInput } }, required: true },
  },
  responses: {
    422: timeRefused,
    200: { description: "Updated", content: { "application/json": { schema: entryBody } } },
    400: badInput,
    404: notFound,
  },
});

registry.registerPath({
  method: "delete",
  path: "/trips/{id}/journal/{entryId}",
  summary: "Delete a diary entry",
  tags: ["Trips"],
  request: { params: z.object({ id: z.string().uuid(), entryId: z.string().uuid() }) },
  responses: { 204: deleted, 404: notFound },
});

const stopNotOnTrip = {
  description:
    "Invalid input; `code` STOP_NOT_ON_TRIP (with `field` stopId) when the stop is not on " +
    "this trip — neither on its timeline nor a station of a roadtrip filed on it. A stop " +
    "that does not exist answers the same.",
  content: errorContent,
};
const photoParams = z.object({ id: z.string().uuid(), photoId: z.string().uuid() });

registry.registerPath({
  method: "get",
  path: "/trips/{id}/photos",
  summary: "List a trip's photos",
  description:
    "The gallery without the rest of the trip, in gallery order, at most 1000; the cover's " +
    "internal row is left out. A journal entry picks its photos from this list (`photoIds`). " +
    "`stopId` narrows it to the photos filed at one stop — a roadtrip station's photos; a " +
    "stop not on the trip is a 400, never an empty list.",
  tags: ["Trips"],
  request: { params: tripId, query: listTripPhotosQuerySchema },
  responses: {
    200: {
      description: "Photos",
      content: {
        "application/json": { schema: z.object({ photos: z.array(tripPhotoResponse) }) },
      },
    },
    400: stopNotOnTrip,
    404: notFound,
  },
});

registry.registerPath({
  method: "post",
  path: "/trips/{id}/photos",
  summary: "Upload trip photos",
  description:
    "multipart/form-data; up to 20 files in `photos`. An optional `stopId` field files every " +
    "photo of the request at that stop of the trip (forgejo#139); it is checked before " +
    "anything is stored, and a refused request keeps no row and no file. JPEG, PNG, WebP, " +
    "GIF, HEIC and HEIF are accepted; a HEIC/HEIF original is kept as uploaded and gets a " +
    "JPEG copy for display. `takenAt`, `lat` and `lon` are read from each file's EXIF " +
    "where it carries them (forgejo#192). The optional text fields of the same names " +
    "(companion#59) fill only what the file's EXIF did not say — EXIF wins — and are " +
    "accepted with exactly ONE file; beside several files, or with an offset-less " +
    "`takenAt`, the request is a 400 and nothing is stored. With `clientRef` (one file only) a " +
    "resend of the same photo answers 200 with the photo the first send made; the same key " +
    "with another photo is 409 `CLIENT_REF_REUSED`, a deleted one 410 `CLIENT_REF_TARGET_GONE`.",
  tags: ["Trips"],
  request: {
    params: tripId,
    body: {
      content: {
        "multipart/form-data": {
          schema: tripPhotoUploadFieldsSchema.merge(captureFieldsSchema).extend({
            photos: z.array(z.string().openapi({ format: "binary" })),
            clientRef: z
              .string()
              .optional()
              .describe("The client's key for this upload (one file)"),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "A resend with the same clientRef: the photo the first send made",
      content: {
        "application/json": { schema: z.object({ photos: z.array(tripPhotoResponse) }) },
      },
    },
    201: {
      description: "Uploaded",
      content: {
        "application/json": { schema: z.object({ photos: z.array(tripPhotoResponse) }) },
      },
    },
    400: stopNotOnTrip,
    404: notFound,
    422: photoUnreadable,
    503: photoConversionUnavailable,
  },
});

registry.registerPath({
  method: "patch",
  path: "/trips/{id}/photos/{photoId}",
  summary: "Update a photo's caption, order, date or stop",
  description:
    "`stopId` files the photo at a stop of this trip or takes it off one (null); absent " +
    "leaves it where it is.",
  tags: ["Trips"],
  request: {
    params: photoParams,
    body: { content: { "application/json": { schema: updateTripPhotoSchema } } },
  },
  responses: {
    200: {
      description: "Updated",
      content: { "application/json": { schema: z.object({ photo: tripPhotoResponse }) } },
    },
    400: stopNotOnTrip,
    404: notFound,
  },
});

registry.registerPath({
  method: "delete",
  path: "/trips/{id}/photos/{photoId}",
  summary: "Delete a photo",
  tags: ["Trips"],
  request: { params: z.object({ id: z.string().uuid(), photoId: z.string().uuid() }) },
  responses: { 204: deleted, 404: notFound },
});

registry.registerPath({
  method: "get",
  path: "/trips/{id}/photos/{photoId}/file",
  summary: "Fetch a photo's bytes",
  description:
    "Ownership-checked and browser-cacheable. Sets its own `Cache-Control: private`, " +
    "overriding the API-wide `no-store` — private, never public, so a shared cache " +
    "cannot hold one user's photo. A HEIC/HEIF original is answered as its JPEG copy " +
    "unless `variant=original` asks for the uploaded bytes.",
  tags: ["Trips"],
  request: {
    params: z.object({ id: z.string().uuid(), photoId: z.string().uuid() }),
    query: photoFileQuerySchema,
  },
  responses: {
    200: { description: "Image bytes", content: { "image/*": { schema: z.string() } } },
    404: notFound,
    503: photoConversionUnavailable,
  },
});

registry.registerPath({
  method: "post",
  path: "/trips/{id}/cover",
  summary: "Set the trip's cover image",
  description:
    "multipart/form-data, field `cover`. HEIC/HEIF is accepted like on the photo upload: " +
    "kept as uploaded, served as its JPEG copy.",
  tags: ["Trips"],
  request: { params: tripId },
  responses: {
    200: { description: "Cover set" },
    404: notFound,
    422: photoUnreadable,
    503: photoConversionUnavailable,
  },
});

registry.registerPath({
  method: "post",
  path: "/trips/{id}/summarize",
  summary: "Write a summary of the trip with a language model",
  description:
    "Asks the instance's Ollama (Admin → Parser, or OLLAMA_URL) for a three-paragraph " +
    "summary built from the trip's flights, cruises, stays, place visits, stops and " +
    "journal, in the requested language, and STORES it on the trip — the next read of " +
    'the trip carries it, with `summarySource` "llm", `summaryGeneratedAt` and ' +
    "`summaryEntryCount`. A person's edit through PATCH (a CHANGED text) turns the source " +
    'to "user" and clears the other two; null in all three is unknown — every summary ' +
    "written before 2.7. Rate-limited like the parsers; a run can take minutes.",
  tags: ["Trips"],
  request: {
    params: tripId,
    body: {
      content: {
        "application/json": {
          schema: z.object({
            language: z
              .enum(["de", "en"])
              .optional()
              .describe("Language of the summary. Absent means German."),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "Summary",
      content: {
        "application/json": {
          schema: z.object({
            summary: z.string(),
            model: z.string(),
            language: z.enum(["de", "en"]),
            durationMs: z.number().int(),
            summarySource: z
              .literal("llm")
              .describe("Stored on the trip with the text, as are the two fields below"),
            summaryGeneratedAt: z.string().datetime(),
            summaryEntryCount: z
              .number()
              .int()
              .describe(
                "Entries the model was given: flights, cruises, stays, place visits, stops and " +
                  "journal entries"
              ),
          }),
        },
      },
    },
    404: notFound,
    503: { description: "No model configured", content: errorContent },
  },
});

registry.registerPath({
  method: "post",
  path: "/trips/detect",
  summary: "Propose trips from flights that have none",
  description:
    "A suggestion, not a write: it groups unassigned flights by closeness in time " +
    "and returns candidates. Creating them is a separate call.",
  tags: ["Trips"],
  responses: { 200: { description: "Candidate trips" } },
});

registry.registerPath({
  method: "post",
  path: "/trips/merge",
  summary: "Merge several trips into one",
  tags: ["Trips"],
  responses: {
    200: { description: "Merged", content: { "application/json": { schema: tripResponse } } },
    400: badInput,
  },
});

registry.registerPath({
  method: "get",
  path: "/trips/cleanup/micro",
  summary: "List trips too small to be worth keeping",
  description: "Reports only; dissolving them is the separate call below.",
  tags: ["Trips"],
  responses: { 200: { description: "Micro trips" } },
});

registry.registerPath({
  method: "post",
  path: "/trips/cleanup/dissolve",
  summary: "Dissolve the named trips",
  description:
    "Removes the trips and leaves everything that pointed at them, exactly as " +
    "DELETE /trips/{id} does.",
  tags: ["Trips"],
  responses: { 200: { description: "Dissolved" }, 400: badInput },
});
