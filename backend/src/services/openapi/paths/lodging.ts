/**
 * Lodging endpoints: the properties, and the stays inside them.
 *
 * Two shapes matter to a consumer and neither is guessable from the route
 * names, so both are spelled out here:
 *
 * A LODGING is a place. A STAY is one visit to it, and everything episodic
 * lives on the stay rather than on the property — dates, price, board, room,
 * ratings, the trip it belonged to. Three nights in the same hotel twice a year
 * is one lodging and two stays.
 *
 * A stay may be DATELESS. "A hotel in Lisbon, sometime in 2011" is still a
 * place you slept, and the ratings and price have to go somewhere, so `checkIn`
 * and `checkOut` are nullable and `datePrecision` says what the dates that ARE
 * present actually mean. `nights` exists separately because "three nights, no
 * idea when" and "July 2011, no idea how long" are different gaps and one field
 * cannot carry both.
 */

import { stayTimesSchema } from "../../../schemas/times";
import { stayDayFieldShape } from "../entryDayFields";
import { z } from "zod";

import { registry } from "../registry";
import { deadlineDayColumns } from "./deadlineColumns";
import { includedRow, prismaColumns } from "../prismaColumns";
import { documentIdsBodySchema } from "../../../schemas/document";
import { clientRefBodySchema } from "../../../schemas/clientRef";
import { clientRefResponses } from "./clientRef";
import { captureFieldsSchema } from "../../photos/captureFields";
import { errorContent, photoConversionUnavailable, photoUnreadable, timeRefused } from "./shared";
import { photoFileQuerySchema } from "../../../schemas/photoVariant";
import {
  createLodgingSchema,
  lodgingQuerySchema,
  stayListQuerySchema,
  proposeLodgingSchema,
  updateLodgingSchema,
  createStaySchema,
  updateStaySchema,
  LODGING_TYPES,
  BOARD_TYPES,
  STAY_STATUSES,
} from "../../../schemas/lodging";

const lodgingCreateInput = registry.register(
  "LodgingCreateInput",
  createLodgingSchema.openapi("LodgingCreateInput")
);

const proposeLodgingInput = registry.register(
  "LodgingProposeInput",
  proposeLodgingSchema.openapi("LodgingProposeInput")
);

const lodgingUpdateInput = registry.register(
  "LodgingUpdateInput",
  updateLodgingSchema.openapi("LodgingUpdateInput")
);

const stayCreateInput = registry.register(
  "StayCreateInput",
  createStaySchema.openapi("StayCreateInput")
);

const stayUpdateInput = registry.register(
  "StayUpdateInput",
  updateStaySchema.openapi("StayUpdateInput")
);

const stay = registry.register(
  "Stay",
  z
    .object({
      ...prismaColumns("LodgingStay"),
      id: z.string().uuid(),
      lodgingId: z.string().uuid(),
      checkIn: z.string().datetime().nullable(),
      checkOut: z.string().datetime().nullable(),
      checkInTime: z
        .string()
        .nullable()
        .describe('Wall clock "HH:mm" at the property, not an instant'),
      checkOutTime: z.string().nullable(),
      datePrecision: z
        .string()
        .describe("What the dates mean: exact, month or year. A dateless stay says so here."),
      nights: z
        .number()
        .int()
        .nullable()
        .describe(
          "Total nights of the stay, by the server's rule: the check-in to check-out day span " +
            "where both days are exact, else the explicit count; null when neither says. On a " +
            "read it is the resolved figure, not the stored column."
        ),
      status: z.enum(STAY_STATUSES),
      board: z.enum(BOARD_TYPES).nullable(),
      currency: z
        .string()
        .nullable()
        .describe("ISO 4217. The currency the stay was actually paid in."),
      tripId: z.string().uuid().nullable(),
      ...deadlineDayColumns,
      bookingId: z.string().uuid().nullable(),
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
      times: stayTimesSchema,
      ...stayDayFieldShape,
    })
    .describe(
      "One visit to a lodging. Everything episodic lives here rather than on the " +
        "property: dates, price, board, room and ratings. A stay counts as a night " +
        "only after its check-out, so a stay in progress is not yet in the totals."
    )
    .openapi("Stay")
);

const lodging = registry.register(
  "Lodging",
  z
    .object({
      ...prismaColumns("Lodging"),
      id: z.string().uuid(),
      userId: z.string().uuid(),
      type: z.enum(LODGING_TYPES),
      name: z.string(),
      chainId: z.number().int().nullable(),
      address: z.string().nullable(),
      city: z.string().nullable(),
      country: z.string().nullable(),
      lat: z.number().nullable(),
      lon: z.number().nullable(),
      stars: z.number().int().nullable(),
      amenities: z.array(z.string()),
      notes: z.string().nullable(),
      createdAt: z.string().datetime(),
      updatedAt: z.string().datetime(),
      stays: z
        .array(stay)
        .optional()
        .describe(
          "Included by GET /lodging/{id} AND by the list — the row's status pill and " +
            "its delete confirmation are derived from them. This said the list omitted " +
            "them, which it never did."
        ),
      chain: includedRow("chain").nullable().optional(),
      stayCount: z.number().int().optional().describe("Stays that count: check-out is past"),
      nights: z.number().int().optional(),
      overallRating: z.number().nullable().optional(),
      totalSpendBase: z.number().optional().describe("Spend in the account's base currency"),
      totalSpendBaseByCurrency: z.record(z.string(), z.number()).optional(),
    })
    .describe(
      "A place you slept. Created once and reused: the same hotel visited twice " +
        "is one lodging with two stays."
    )
    .openapi("Lodging")
);

registry.registerPath({
  method: "get",
  path: "/lodging",
  summary: "List lodgings",
  description:
    "One page, decided by the server. Sorting, filtering and the total are computed " +
    "over the whole filtered set in SQL, so a page is a page: nights, rating and spend " +
    "order by the stays that COUNT (check-out past, not cancelled), never by the " +
    "bookings still ahead. `meta.total` is that set's size before the slice.",
  tags: ["Lodging"],
  request: { query: lodgingQuerySchema },
  responses: {
    200: {
      description: "One page of lodgings, each with its stays and derived figures",
      content: {
        "application/json": {
          schema: z.object({
            success: z.boolean(),
            data: z.array(lodging),
            meta: z.object({
              total: z.number().int().describe("Rows matching the filters, before the page slice"),
              limit: z.number().int(),
              offset: z.number().int(),
            }),
          }),
        },
      },
    },
    400: { description: "Invalid query", content: errorContent },
  },
});

const stayListItem = registry.register(
  "StayListItem",
  stay
    .extend({
      lodging: z.object({
        id: z.string().uuid(),
        name: z.string(),
        type: z.enum(LODGING_TYPES),
        city: z.string().nullable(),
        country: z.string().nullable(),
        chainId: z.number().int().nullable(),
        isoCountryCode: z.string().nullable(),
      }),
      trip: z.object({ id: z.string().uuid(), name: z.string() }).nullable(),
    })
    .describe("A stay together with the house it belongs to and the trip it is linked to.")
    .openapi("StayListItem")
);

registry.registerPath({
  method: "get",
  path: "/lodging/stays",
  summary: "List stays across all lodgings, in check-in order",
  description:
    "The chronological view: every stay of the account, newest check-in first (`order=asc` " +
    "reverses it), undated stays last. `from` / `to` (calendar days) narrow it to the stays " +
    "whose span touches that window - a coarse superset, so an adjacent check-out/check-in " +
    "day is included; the exact overlap rule is the client's. `meta.total` is the size of " +
    "the filtered set before the page slice.",
  tags: ["Lodging"],
  request: { query: stayListQuerySchema },
  responses: {
    200: {
      description: "One page of stays, each with its house and trip",
      content: {
        "application/json": {
          schema: z.object({
            success: z.boolean(),
            data: z.array(stayListItem),
            meta: z.object({
              total: z.number().int().describe("Stays matching the filters, before the page slice"),
              limit: z.number().int(),
              offset: z.number().int(),
            }),
          }),
        },
      },
    },
    400: { description: "Invalid query", content: errorContent },
  },
});

registry.registerPath({
  method: "get",
  path: "/lodging/{id}/delete-facts",
  summary: "What deleting a lodging takes with it besides its stays",
  description:
    "Counts, in one request, the photographs of the lodging and the kept originals " +
    "(documents) of all of its stays - both are deleted with it. 404 for a lodging " +
    "that is not the caller's.",
  tags: ["Lodging"],
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    200: {
      description: "Counts of what is deleted with the lodging",
      content: {
        "application/json": {
          schema: z.object({
            success: z.boolean(),
            data: z.object({
              photoCount: z.number().int(),
              documentCount: z.number().int(),
            }),
          }),
        },
      },
    },
    404: { description: "Lodging not found", content: errorContent },
  },
});

const lodgingFacets = registry.register(
  "LodgingFacets",
  z
    .object({
      countries: z.array(
        z.object({
          value: z
            .string()
            .describe(
              "What to send back as `country`: the ISO code, or the raw text where none was derived"
            ),
          isoCode: z.string().nullable(),
          count: z.number().int(),
        })
      ),
      years: z.array(z.object({ year: z.number().int(), count: z.number().int() })),
      types: z.array(z.object({ type: z.enum(LODGING_TYPES), count: z.number().int() })),
      statuses: z.array(z.object({ status: z.enum(STAY_STATUSES), count: z.number().int() })),
      summary: z.object({
        lodgings: z.number().int(),
        stays: z.number().int().describe("Stays that COUNT — check-out past, not cancelled"),
        nights: z.number().int(),
        chains: z.number().int().describe("Distinct named chains; independents count for none"),
      }),
    })
    .describe(
      "Filter options and totals for one query. Each facet is counted under every " +
        "ACTIVE filter EXCEPT its own, so the list you are choosing from never shrinks " +
        "to the value already chosen. The summary is counted under all of them, by the " +
        "same counting rule the rows use. " +
        "There is deliberately NO `chains` facet. `chainId` is a filter this API " +
        "accepts and no client sends, so counting that option list on every request " +
        "would be work for nobody; it returns when something can choose from it. " +
        "`summary.chains` is a different figure — how many named chains the matching " +
        "houses belong to — and is here."
    )
    .openapi("LodgingFacets")
);

registry.registerPath({
  method: "get",
  path: "/lodging/facets",
  summary: "Filter options and totals for a lodging query",
  description:
    "Takes the same query as GET /lodging and ignores its paging and sorting. " +
    "Answers what the filter bar should offer and what the summary above the table " +
    "should say — both over the whole filtered set, which a page cannot know.",
  tags: ["Lodging"],
  request: { query: lodgingQuerySchema },
  responses: {
    200: {
      description: "Facets and summary",
      content: {
        "application/json": {
          schema: z.object({ success: z.boolean(), data: lodgingFacets }),
        },
      },
    },
    400: { description: "Invalid query", content: errorContent },
  },
});

const lodgingProposal = registry.register(
  "LodgingProposal",
  z
    .object({
      action: z.enum(["create", "merge"]).openapi({
        description:
          "`merge` means a stored house is close enough to ASK the person about. " +
          "It never means the server merged anything — this route writes nothing.",
      }),
      match: z
        .object({
          id: z.string().uuid(),
          name: z.string(),
          address: z.string().nullable(),
          city: z.string().nullable(),
          distanceMetres: z
            .number()
            .nullable()
            .openapi({
              description:
                "Metres between the geocoded scan and the stored pin. Null when the " +
                "match came from the name because one side had no coordinates.",
            }),
          stayCount: z.number().int(),
          fillsFields: z.array(z.string()).openapi({
            description: "Columns the stored row is missing that this scan could complete.",
            example: ["address", "coordinates"],
          }),
        })
        .nullable(),
      reason: z.enum(["coordinates", "name"]).nullable(),
      confidence: z.number().openapi({
        description:
          "Ordinal, not a probability: it exists so a client can sort candidates and " +
          "pick a threshold. Do not show it to a user as a percentage.",
        example: 0.95,
      }),
    })
    .openapi("LodgingProposal")
);

registry.registerPath({
  method: "post",
  path: "/lodging/propose",
  summary: "Ask whether a scanned house is one already stored",
  description:
    "Answers without writing. The server geocodes the incoming address — which the " +
    "parse does not — and compares positions, so an OCR typo in the name or the town " +
    "no longer produces a second house. Falls back to a fuzzy name comparison when " +
    "either side has no coordinates.",
  tags: ["Lodging"],
  request: {
    body: {
      content: { "application/json": { schema: proposeLodgingInput } },
    },
  },
  responses: {
    200: {
      description: "Whether to create or to ask about a match",
      content: {
        "application/json": {
          schema: z.object({ success: z.boolean(), data: lodgingProposal }),
        },
      },
    },
    400: { description: "Invalid input", content: errorContent },
  },
});

const rankedValue = z.object({ name: z.string(), usageCount: z.number().int() });

const lodgingEntrySuggestions = registry.register(
  "LodgingEntrySuggestions",
  z
    .object({
      amenities: z.array(rankedValue),
      roomAmenities: z.array(rankedValue),
      roomNumbers: z.array(z.string()),
      roomCategories: z.array(z.string()),
      boards: z.array(z.string()),
    })
    .openapi("LodgingEntrySuggestions")
);

registry.registerPath({
  method: "get",
  path: "/lodging/entry-suggestions",
  summary: "Values the lodging and stay forms can offer from the caller's own lodgings",
  description:
    "The amenities the caller has recorded for houses and for rooms, each merged " +
    "case-insensitively and ranked by use (at most 30). With `lodgingId`: the room numbers " +
    "of the caller's stays in that house, and room categories and board types from that " +
    "house first, then its chain, then any house (board `none` is never suggested). A " +
    "lodgingId that is not the caller's is treated as absent. Only the caller's own rows are read.",
  tags: ["Lodging"],
  request: { query: z.object({ lodgingId: z.string().uuid().optional() }) },
  responses: {
    200: {
      description: "Suggestions",
      content: {
        "application/json": {
          schema: z.object({ success: z.boolean(), data: lodgingEntrySuggestions }),
        },
      },
    },
    400: { description: "Invalid input", content: errorContent },
  },
});

registry.registerPath({
  method: "get",
  path: "/lodging/{id}",
  summary: "Get a lodging with its stays",
  tags: ["Lodging"],
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    200: { description: "Lodging", content: { "application/json": { schema: lodging } } },
    404: { description: "Not found", content: errorContent },
  },
});

registry.registerPath({
  method: "post",
  path: "/lodging",
  summary: "Create a lodging",
  description:
    "Creates the PLACE only. A visit to it is a separate call to " +
    "POST /lodging/{id}/stays — a lodging with no stays is a legitimate state, " +
    "which is what makes a wishlist entry possible.",
  tags: ["Lodging"],
  request: {
    body: {
      content: { "application/json": { schema: lodgingCreateInput.and(clientRefBodySchema) } },
      required: true,
    },
  },
  responses: {
    201: { description: "Created", content: { "application/json": { schema: lodging } } },
    ...clientRefResponses({ "application/json": { schema: lodging } }),
    400: { description: "Invalid input", content: errorContent },
  },
});

registry.registerPath({
  method: "patch",
  path: "/lodging/{id}",
  summary: "Update a lodging",
  description: "At least one field must be present; an empty body is rejected rather than ignored.",
  tags: ["Lodging"],
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { "application/json": { schema: lodgingUpdateInput } }, required: true },
  },
  responses: {
    200: { description: "Updated", content: { "application/json": { schema: lodging } } },
    400: { description: "Invalid input", content: errorContent },
    404: { description: "Not found", content: errorContent },
  },
});

registry.registerPath({
  method: "delete",
  path: "/lodging/{id}",
  summary: "Delete a lodging and every stay in it",
  tags: ["Lodging"],
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    204: { description: "Deleted" },
    404: { description: "Not found", content: errorContent },
  },
});

registry.registerPath({
  method: "post",
  path: "/lodging/{id}/stays",
  summary: "Add a stay to a lodging",
  description:
    "Dates are optional. A stay with neither date is recorded as dateless and " +
    "carries its `nights` explicitly; `datePrecision` says how exact the dates " +
    "that are present should be read.",
  tags: ["Lodging"],
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: {
      content: {
        "application/json": {
          schema: stayCreateInput.and(documentIdsBodySchema).and(clientRefBodySchema),
        },
      },
      required: true,
    },
  },
  responses: {
    422: timeRefused,
    201: { description: "Created", content: { "application/json": { schema: stay } } },
    ...clientRefResponses({ "application/json": { schema: stay } }),
    400: { description: "Invalid input", content: errorContent },
    404: { description: "Lodging not found", content: errorContent },
  },
});

registry.registerPath({
  method: "patch",
  path: "/lodging/{id}/stays/{stayId}",
  summary: "Update a stay",
  tags: ["Lodging"],
  request: {
    params: z.object({ id: z.string().uuid(), stayId: z.string().uuid() }),
    body: { content: { "application/json": { schema: stayUpdateInput } }, required: true },
  },
  responses: {
    422: timeRefused,
    200: { description: "Updated", content: { "application/json": { schema: stay } } },
    400: { description: "Invalid input", content: errorContent },
    404: { description: "Not found", content: errorContent },
  },
});

registry.registerPath({
  method: "delete",
  path: "/lodging/{id}/stays/{stayId}",
  summary: "Delete a stay",
  tags: ["Lodging"],
  request: { params: z.object({ id: z.string().uuid(), stayId: z.string().uuid() }) },
  responses: {
    204: { description: "Deleted" },
    404: { description: "Not found", content: errorContent },
  },
});

registry.registerPath({
  method: "get",
  path: "/lodging/fx-preview",
  summary: "Convert an amount into the display currency",
  description:
    "What a price in another currency is worth on a given date, using the same " +
    "rates a stay's stored snapshot uses. Rate-limited: it is a lookup, not a bulk " +
    "conversion endpoint.",
  tags: ["Lodging"],
  request: {
    query: z.object({
      amount: z.coerce.number(),
      from: z.string().length(3),
      date: z.string().describe("ISO date; the rate is taken as of this day"),
    }),
  },
  responses: {
    200: {
      description: "Converted amount",
      content: {
        "application/json": {
          schema: z.object({
            amount: z.number(),
            currency: z.string(),
            rate: z.number(),
            asOf: z.string(),
          }),
        },
      },
    },
    400: { description: "Invalid input", content: errorContent },
    429: { description: "Too many requests", content: errorContent },
  },
});

// ------------------------------------------------------------- photographs

/**
 * Photographs of a HOUSE, not of a stay.
 *
 * A photo of the building, the lobby or the view is a fact about the place and
 * survives every visit to it; a stay-level photo would be re-uploaded on every
 * return. Ownership is read off the LODGING — a photo id alone reaches nothing.
 */
const uuid = z.string().uuid();
const notFound = { description: "Not found", content: errorContent };
const badInput = { description: "Invalid input", content: errorContent };
const deleted = { description: "Deleted" };

const lodgingPhotoTag = ["Lodging"];

registry.registerPath({
  method: "get",
  path: "/lodging/{lodgingId}/photos",
  summary: "Photographs of a lodging",
  tags: lodgingPhotoTag,
  request: { params: z.object({ lodgingId: uuid }) },
  responses: {
    200: {
      description: "Photos, in the user's order",
      content: {
        "application/json": {
          schema: z.object({
            success: z.literal(true),
            data: z.array(
              z.object({
                id: uuid,
                url: z.string(),
                caption: z.string().nullable(),
                sortIdx: z.number().int(),
                mimetype: z.string(),
                sizeBytes: z.number().int(),
                createdAt: z.string(),
                takenAt: z
                  .null()
                  .describe(
                    "Always null: a lodging photo stores neither when nor where it was " +
                      "taken. Present so every photo reads the same; never the upload time."
                  ),
                lat: z.null(),
                lon: z.null(),
              })
            ),
          }),
        },
      },
    },
    404: notFound,
  },
});

registry.registerPath({
  method: "post",
  path: "/lodging/{lodgingId}/photos",
  summary: "Add photographs to a lodging",
  description:
    "multipart/form-data, field `photos`, up to 20 files — JPEG, PNG, WebP, GIF, HEIC or " +
    "HEIF. A HEIC/HEIF original is kept as uploaded and gets a JPEG copy for display. " +
    "A rejected upload removes the bytes it had already written — otherwise the " +
    "directory grows by every failed attempt. The optional text fields `takenAt`, `lat` " +
    "and `lon` (companion#59) are validated on the same terms as on the trip and visit " +
    "photo routes — one file only, `takenAt` with an offset — but NOT stored: a lodging " +
    "photo has no column for when or where it was taken.",
  tags: lodgingPhotoTag,
  request: {
    params: z.object({ lodgingId: uuid }),
    body: {
      content: {
        "multipart/form-data": {
          schema: captureFieldsSchema.extend({
            photos: z.array(z.string().openapi({ format: "binary" })),
          }),
        },
      },
    },
  },
  responses: {
    201: { description: "Added" },
    400: { description: "No photos, or a file the filter refused", content: errorContent },
    404: notFound,
    422: photoUnreadable,
    503: photoConversionUnavailable,
  },
});

registry.registerPath({
  method: "get",
  path: "/lodging/{lodgingId}/photos/{photoId}/file",
  summary: "Fetch a lodging photo's bytes",
  description:
    "Sets its own `Cache-Control: private`, overriding the API-wide `no-store`. " +
    "Private and never public: a shared cache must not hold one user's photo. A " +
    "HEIC/HEIF original is answered as its JPEG copy unless `variant=original` asks " +
    "for the uploaded bytes.",
  tags: lodgingPhotoTag,
  request: { params: z.object({ lodgingId: uuid, photoId: uuid }), query: photoFileQuerySchema },
  responses: {
    200: { description: "Image bytes", content: { "image/*": { schema: z.string() } } },
    404: notFound,
  },
});

registry.registerPath({
  method: "patch",
  path: "/lodging/{lodgingId}/photos/{photoId}",
  summary: "Caption or reorder a lodging photo",
  tags: lodgingPhotoTag,
  request: { params: z.object({ lodgingId: uuid, photoId: uuid }) },
  responses: { 200: { description: "Updated" }, 400: badInput, 404: notFound },
});

registry.registerPath({
  method: "delete",
  path: "/lodging/{lodgingId}/photos/{photoId}",
  summary: "Delete a lodging photo",
  description:
    "The row goes first and the bytes second. The other order can delete the " +
    "file and then fail the row, leaving a photo the client still lists and can " +
    "never show.",
  tags: lodgingPhotoTag,
  request: { params: z.object({ lodgingId: uuid, photoId: uuid }) },
  responses: { 204: deleted, 404: notFound },
});
