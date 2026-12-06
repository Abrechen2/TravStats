/**
 * Flight endpoints.
 */

import { z } from "zod";

import { registry } from "../registry";
import {
  errorContent,
  flightCreateInput,
  flightUpdateInput,
  flightResponse,
  timeRefused,
} from "./shared";
import { documentIdsBodySchema } from "../../../schemas/document";
import { clientRefBodySchema } from "../../../schemas/clientRef";
import { clientRefResponses } from "./clientRef";
import { FLIGHT_SORT_FIELDS } from "../../../schemas/flight";

registry.registerPath({
  method: "get",
  path: "/flights",
  summary: "List flights",
  description:
    "Returns the authenticated user's flights, newest departure first. " +
    "Pagination via `limit` (default 100, max 500) and `offset`; `total` is " +
    "the size of the FILTERED set, so a client can page without holding the " +
    "logbook. Every filter below narrows both.",
  tags: ["Flights"],
  request: {
    query: z.object({
      limit: z.coerce.number().int().min(1).max(500).optional(),
      offset: z.coerce.number().int().min(0).optional(),
      status: z.string().optional().describe("Filter to a single flight status"),
      year: z.coerce
        .number()
        .int()
        .optional()
        .describe("Calendar year of the departure, on the departure airport's clock"),
      month: z.coerce
        .number()
        .int()
        .min(1)
        .max(12)
        .optional()
        .describe(
          "Calendar month of the departure (1-12), on the departure airport's " +
            "clock. Combinable with `year`."
        ),
      q: z
        .string()
        .optional()
        .describe(
          "Free text, case-insensitive, OR'ed over flight number, airline name " +
            "and codes, both airport codes and both airport names."
        ),
      airline: z.string().optional().describe("Substring match on the airline name"),
      airlineExact: z
        .string()
        .optional()
        .describe("Exact airline name, as `/flights/facets` reports it"),
      tripId: z
        .string()
        .optional()
        .describe("A trip id, or `with` / `without` for any trip / no trip"),
      specialType: z
        .string()
        .optional()
        .describe(
          "One of the eight special-flight types, or `standard` (no type) / `special` (any type)"
        ),
      sort: z
        .enum(FLIGHT_SORT_FIELDS)
        .optional()
        .describe("Sort key; every key carries a tie-breaker, so the order is total"),
      order: z.enum(["asc", "desc"]).optional(),
    }),
  },
  responses: {
    200: {
      description: "List of flights",
      content: {
        "application/json": {
          schema: z.object({
            flights: z.array(flightResponse),
            total: z.number(),
          }),
        },
      },
    },
    401: { description: "Missing or invalid token", content: errorContent },
  },
});

const rankedValue = z.object({ value: z.string(), usageCount: z.number().int() });

const facetOption = <T extends z.ZodTypeAny>(value: T) =>
  z.object({ value, count: z.number().int() });

registry.registerPath({
  method: "get",
  path: "/flights/entry-suggestions",
  summary: "Suggestions for a flight form from the user's own logbook",
  description:
    "Seats, flight numbers, the frequent flyer number and departure terminals the " +
    "requesting user has recorded before, most frequent first, then most recently flown. " +
    "Flight numbers favour the route (`dep` + `arr`), then the airline; with neither given " +
    "they are the overall ranking. The frequent flyer number is the one from the latest " +
    "flight with the same marketing airline, null without `airline` or without a match. " +
    "Terminals need `dep`. `usage` repeats those three lists with how often each was used, " +
    "in the same order (a flight number counts within the scope it was ranked in: the route, " +
    "then the airline). `airlines` are the user's own marketing airlines and `aircraft` the " +
    "aircraft they flew — the airline's first when `airline` is given. Suggestions only — " +
    "nothing here is written.",
  tags: ["Flights"],
  request: {
    query: z.object({
      airline: z.string().max(100).optional().describe("Marketing airline name, IATA or ICAO"),
      dep: z.string().optional().describe("Departure airport, IATA or ICAO"),
      arr: z.string().optional().describe("Arrival airport, IATA or ICAO"),
    }),
  },
  responses: {
    200: {
      description: "Ranked suggestions; empty lists where the logbook has nothing to offer",
      content: {
        "application/json": {
          schema: z.object({
            seats: z.array(z.string()),
            flightNumbers: z.array(z.string()),
            frequentFlyerNumber: z.string().nullable(),
            departureTerminals: z.array(z.string()),
            usage: z.object({
              seats: z.array(rankedValue),
              flightNumbers: z.array(rankedValue),
              departureTerminals: z.array(rankedValue),
            }),
            airlines: z.array(
              z.object({
                name: z
                  .string()
                  .nullable()
                  .describe("Most-used spelling; null when only a code was recorded"),
                iata: z.string().nullable(),
                icao: z.string().nullable(),
                usageCount: z.number().int(),
              })
            ),
            aircraft: z.array(rankedValue),
          }),
        },
      },
    },
    400: { description: "Validation failed", content: errorContent },
    401: { description: "Missing or invalid token", content: errorContent },
    429: { description: "Rate limit exceeded", content: errorContent },
  },
});

registry.registerPath({
  method: "get",
  path: "/flights/facets",
  summary: "Filter options and headline figures for a flight list",
  description:
    "The year and airline option lists for the current filter set, each " +
    "counted under every OTHER filter but not its own (standard faceting), " +
    "plus the summary figures for the filtered set with ALL filters applied. " +
    "Takes the same query parameters as `GET /flights`; `limit`, `offset`, " +
    "`sort` and `order` are ignored. Lets a client page through the list " +
    "without holding it.",
  tags: ["Flights"],
  request: {
    query: z.object({
      q: z.string().optional(),
      year: z.coerce.number().int().optional(),
      month: z.coerce.number().int().min(1).max(12).optional(),
      status: z.string().optional(),
      airline: z.string().optional(),
      airlineExact: z.string().optional(),
      tripId: z.string().optional(),
      specialType: z.string().optional(),
    }),
  },
  responses: {
    200: {
      description: "Facet option lists and summary figures",
      content: {
        "application/json": {
          schema: z.object({
            years: z.array(facetOption(z.number().int())),
            airlines: z.array(
              facetOption(z.string()).extend({
                code: z
                  .string()
                  .nullable()
                  .describe(
                    "The IATA code, else the ICAO code, the flights of this spelling carry " +
                      "(the most common one); null when neither is known"
                  ),
              })
            ),
            summary: z.object({
              flights: z.number().int(),
              airlines: z.number().int().describe("Distinct carriers by IATA identity"),
              airports: z.number().int().describe("Distinct IATA codes across both ends"),
              withoutAirline: z
                .number()
                .int()
                .describe("Flights naming no carrier, excluded from `airlines`"),
            }),
          }),
        },
      },
    },
    401: { description: "Missing or invalid token", content: errorContent },
  },
});

registry.registerPath({
  method: "get",
  path: "/flights/{id}",
  summary: "Get a single flight",
  tags: ["Flights"],
  request: {
    params: z.object({ id: z.string().uuid() }),
  },
  responses: {
    200: {
      description: "Flight",
      content: { "application/json": { schema: flightResponse } },
    },
    404: { description: "Not found", content: errorContent },
  },
});

const flightCreated = {
  "application/json": {
    schema: z.object({ flight: flightResponse, mergedFields: z.array(z.string()).optional() }),
  },
};
const flightRefResponses = clientRefResponses(flightCreated);

registry.registerPath({
  method: "post",
  path: "/flights",
  summary: "Create a flight",
  description:
    "Creates a new flight. Pass `?merge=true` to enrich an existing matching " +
    "flight (same flightNumber + departureTime ± window) instead of creating " +
    "a duplicate row — empty fields on the existing flight are filled, " +
    "non-empty fields are preserved. Pass `?force=true` to skip duplicate " +
    "detection and always create.",
  tags: ["Flights"],
  request: {
    query: z.object({
      merge: z.enum(["true", "false"]).optional(),
      force: z.enum(["true", "false"]).optional(),
    }),
    body: {
      content: {
        "application/json": {
          schema: flightCreateInput.and(documentIdsBodySchema).and(clientRefBodySchema),
        },
      },
    },
  },
  responses: {
    422: timeRefused,
    201: { description: "Flight created", content: flightCreated },
    ...flightRefResponses,
    200: {
      description:
        "`?merge=true` folded the data into an existing flight (`mergedFields` names what " +
        "it filled), or " +
        flightRefResponses[200].description,
      content: flightCreated,
    },
    400: { description: "Validation failed", content: errorContent },
    409: {
      description:
        flightRefResponses[409].description +
        " Otherwise: duplicate detected (omit `?force` or pass `?merge=true` to handle). A document import " +
        'of a flight already stored answers `{ error: "already_imported", data: { id, ' +
        "filledDeadlines? } }`: nothing is overwritten, but an `onlineCheckInOpensAt` the stored " +
        "flight lacks is filled and named in `filledDeadlines` (forgejo#285).",
      content: errorContent,
    },
  },
});

registry.registerPath({
  method: "put",
  path: "/flights/{id}",
  summary: "Update a flight",
  description:
    "Replaces the editable fields of an existing flight. Server-managed " +
    "fields (id, userId, createdAt, enrichmentHistory) are never accepted.",
  tags: ["Flights"],
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { "application/json": { schema: flightUpdateInput } } },
  },
  responses: {
    422: timeRefused,
    200: {
      description: "Flight updated",
      content: { "application/json": { schema: flightResponse } },
    },
    404: { description: "Not found", content: errorContent },
  },
});

registry.registerPath({
  method: "delete",
  path: "/flights/{id}",
  summary: "Delete a flight",
  tags: ["Flights"],
  request: {
    params: z.object({ id: z.string().uuid() }),
  },
  responses: {
    204: { description: "Deleted" },
    404: { description: "Not found", content: errorContent },
  },
});
