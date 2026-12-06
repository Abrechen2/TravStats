/** Ferry crossing contract (dennis/TravStats forgejo#293). */
import { z } from "zod";
import { registry } from "../registry";
import { prismaColumns } from "../prismaColumns";
import {
  createFerryJourneySchema,
  updateFerryJourneySchema,
  ferryQuerySchema,
} from "../../../schemas/ferry";
import { clientRefBodySchema } from "../../../schemas/clientRef";
import { clientRefResponses } from "./clientRef";
import { documentIdsBodySchema } from "../../../schemas/document";
import { ferryTimesSchema } from "../../../schemas/times";
import { manualRouteSchema } from "../../ferry/ferryManualRoute";
import { errorContent, timeRefused } from "./shared";
// The link snapshot never leaves the server (see withFerryTimes).
const { roadtripLegBefore: _linkSnapshot, ...ferryColumns } = prismaColumns("FerryJourney");
const journey = registry.register(
  "FerryJourney",
  z.object({
    ...ferryColumns,
    trip: z.object({ id: z.string(), name: z.string(), color: z.string() }).nullable().optional(),
    times: ferryTimesSchema,
  })
);
const envelope = <T extends z.ZodTypeAny>(data: T) => z.object({ success: z.literal(true), data });
const json = <T extends z.ZodTypeAny>(schema: T) => ({ "application/json": { schema } });
const params = z.object({ id: z.string().uuid() });
const errors = {
  400: { description: "Invalid input", content: errorContent },
  401: { description: "Authentication required", content: errorContent },
  403: { description: "Write scope required", content: errorContent },
  404: { description: "Entry not found or not owned", content: errorContent },
  409: { description: "Roadtrip link conflicts with this change", content: errorContent },
  422: timeRefused,
};
registry.registerPath({
  method: "post",
  path: "/ferry/{id}/route",
  tags: ["Ferry"],
  summary: "Calculate a schematic sea route for a straight crossing",
  description:
    "Stores geometrySource=sea_route and distanceSource=sea_route (unless a user distance is present). This is an estimate, not a recorded ship track. The linked ferry leg is updated atomically; manual lines are preserved. Failed routing leaves the crossing unchanged.",
  request: { params },
  responses: {
    200: {
      description: "Routing outcome",
      content: json(envelope(z.object({ outcome: z.enum(["routed", "straight", "unchanged"]) }))),
    },
    429: { description: "Too many routing requests", content: errorContent },
    ...errors,
  },
});
registry.registerPath({
  method: "put",
  path: "/ferry/{id}/route-override",
  tags: ["Ferry"],
  summary: "Draw a crossing's route by hand",
  description:
    "Sets the crossing's line from [lon, lat] points (3 to 64): both ends within 1 km of the terminals (they are snapped onto them), at least one via point between. Stores geometrySource=manual; the distance follows the line unless the user typed one. A later re-route never overwrites it; moving a terminal drops it. Body `scope`: `pair` (default) makes it the line of every crossing the user has between the same two ports, both directions (a crossing with its own line keeps it); `journey` keeps it on this crossing. Additive: clients that only read geometry need no change. Error codes: FERRY_ROUTE_INVALID, FERRY_ROUTE_NOT_ANCHORED.",
  request: {
    params,
    body: { content: json(manualRouteSchema.openapi("FerryManualRoute")) },
  },
  responses: {
    200: { description: "The updated crossing", content: json(envelope(journey)) },
    429: { description: "Too many requests", content: errorContent },
    ...errors,
  },
});
registry.registerPath({
  method: "delete",
  path: "/ferry/{id}/route-override",
  tags: ["Ferry"],
  summary: "Drop a hand-drawn route",
  description:
    "Returns the crossing to a straight line and tries the sea router again; meta.seaRoute is routed, straight or unchanged (there was no manual line). Query `scope`: `all` (default) also removes the pair line, so every crossing that followed it is redrawn; `journey` clears this crossing only.",
  request: { params, query: z.object({ scope: z.enum(["all", "journey"]).optional() }) },
  responses: {
    200: {
      description: "The updated crossing",
      content: json(
        envelope(journey).extend({
          meta: z.object({ seaRoute: z.enum(["routed", "straight", "unchanged"]) }),
        })
      ),
    },
    429: { description: "Too many requests", content: errorContent },
    ...errors,
  },
});
registry.registerPath({
  method: "get",
  path: "/ferry/{id}/route-pair",
  tags: ["Ferry"],
  summary: "How far a hand-drawn line reaches from this crossing",
  description:
    "The number of the user's crossings between the same two ports (both directions, this one included) and whether a pair line is stored.",
  request: { params },
  responses: {
    200: {
      description: "Pair reach",
      content: json(
        envelope(
          z.object({
            count: z.number(),
            from: z.string(),
            to: z.string(),
            hasPairLine: z.boolean(),
          })
        )
      ),
    },
    ...errors,
  },
});
registry.registerPath({
  method: "get",
  path: "/ferry",
  tags: ["Ferry"],
  summary: "List ferry crossings",
  request: { query: ferryQuerySchema },
  responses: {
    200: {
      description: "Paginated crossings",
      content: json(
        envelope(z.array(journey)).extend({
          meta: z.object({
            total: z.number(),
            limit: z.number(),
            offset: z.number(),
            summary: z.object({
              journeys: z.number(),
              operators: z.number(),
              withoutOperator: z.number(),
              stations: z.number(),
            }),
          }),
        })
      ),
    },
    ...errors,
  },
});
registry.registerPath({
  method: "get",
  path: "/ferry/{id}",
  tags: ["Ferry"],
  summary: "Read a ferry crossing",
  request: { params },
  responses: { 200: { description: "Crossing", content: json(envelope(journey)) }, ...errors },
});
/** What a save did to the crossing's sea line (forgejo#323). */
const saved = envelope(journey).extend({
  meta: z.object({
    seaRoute: z
      .enum(["routed", "straight", "unchanged", "failed"])
      .describe(
        "routed: a sea line was computed; straight: no sea way found, the chord stays; unchanged: nothing to route; failed: the crossing is saved but routing failed — retry with POST /ferry/{id}/route"
      ),
  }),
});
registry.registerPath({
  method: "post",
  path: "/ferry",
  tags: ["Ferry"],
  summary: "Create a ferry crossing",
  description:
    "Both ports include coordinates. Times are local wall clocks or calendar days; zones are resolved on the server. After the save the crossing is routed over sea where a way exists; without one, and without a ticket value, its distance is explicitly a straight-line estimate. `meta.seaRoute` says which. Documents and companions use the same ownership rules as other journeys.",
  request: {
    body: {
      content: json(createFerryJourneySchema.and(documentIdsBodySchema).and(clientRefBodySchema)),
    },
  },
  responses: {
    201: { description: "Created", content: json(saved) },
    ...errors,
    ...clientRefResponses(json(saved)),
  },
});
registry.registerPath({
  method: "patch",
  path: "/ferry/{id}",
  description:
    "Optional baseVersion (updatedAt) or If-Match precondition; stale versions return 409 VERSION_CONFLICT.",
  tags: ["Ferry"],
  summary: "Edit a ferry crossing",
  request: {
    params,
    // Both forms are read by `requestedBaseVersion`; naming both differently is a 400. The header is
    // the one rail and rentals use; the body field stays for installed apps.
    headers: z.object({
      "If-Match": z
        .string()
        .optional()
        .describe("The version (`updatedAt`) the edit started from; same as body `baseVersion`."),
    }),
    body: {
      content: json(
        updateFerryJourneySchema.and(
          z.object({
            baseVersion: z.iso
              .datetime({ offset: true })
              .optional()
              .describe("Legacy form of `If-Match`, kept for installed apps."),
          })
        )
      ),
    },
  },
  responses: { 200: { description: "Updated", content: json(saved) }, ...errors },
});
registry.registerPath({
  method: "delete",
  path: "/ferry/{id}",
  tags: ["Ferry"],
  summary: "Delete a ferry crossing and its documents",
  description:
    "Optional If-Match version precondition; stale versions return 409 VERSION_CONFLICT.",
  request: { params, headers: z.object({ "If-Match": z.string().optional() }) },
  responses: { 204: { description: "Deleted" }, ...errors },
});
const leg = z.object({
  id: z.string(),
  mode: z.string(),
  ferryJourney: z.object({ id: z.string() }).nullable(),
  fromStop: z.object({ title: z.string() }),
  toStop: z.object({ title: z.string() }),
  route: z.object({ name: z.string(), tripId: z.string().nullable() }),
});
registry.registerPath({
  method: "get",
  path: "/ferry/roadtrip-legs",
  tags: ["Ferry"],
  summary: "List owned roadtrip legs available for linking",
  description: "Newest first, at most 500; `meta.truncated` says whether older legs were left out.",
  responses: {
    200: {
      description: "Legs",
      content: json(envelope(z.array(leg)).extend({ meta: z.object({ truncated: z.boolean() }) })),
    },
    ...errors,
  },
});
registry.registerPath({
  method: "put",
  path: "/ferry/{id}/roadtrip-leg",
  tags: ["Ferry"],
  summary: "Link a crossing to a roadtrip leg, or unlink with null",
  description:
    "Linking marks the leg as ferry and clears road routing, keeping the leg's previous routing on the crossing (`roadtripLegBefore`). Unlinking, or linking another leg, gives the previous leg that routing back unless it was edited after linking. A crossing and roadtrip must belong to the same trip.",
  request: { params, body: { content: json(z.object({ legId: z.string().uuid().nullable() })) } },
  responses: {
    200: {
      description: "Linked",
      content: json(envelope(z.object({ tripId: z.string().nullable() }))),
    },
    ...errors,
  },
});

registry.registerPath({
  method: "post",
  path: "/ferry/ticket-preview",
  tags: ["Ferry"],
  summary: "Preview ferry ticket values without creating a crossing",
  request: {
    body: {
      content: json(
        z.union([
          z.object({ documentId: z.string().uuid() }),
          z.object({ text: z.string().min(1).max(60000) }),
        ])
      ),
    },
  },
  responses: {
    200: {
      description: "Evidence-backed proposals for user review",
      content: json(
        envelope(
          z.object({
            crossings: z.array(
              z.record(z.string(), z.object({ value: z.string(), evidence: z.string() }))
            ),
            parser: z
              .string()
              .nullable()
              .describe('"template", "labels" or "llm"; a ferry template is asked first'),
            reason: z.string().nullable(),
            provider: z.unknown().nullable(),
            template: z
              .object({ id: z.string(), source: z.enum(["workshop", "repository"]) })
              .optional()
              .describe("The ferry template that read the ticket, when one did (forgejo#309)"),
          })
        )
      ),
    },
    ...errors,
    415: { description: "Document format not supported" },
    429: { description: "Rate limited" },
  },
});
registry.registerPath({
  method: "get",
  path: "/ferry/live-availability",
  tags: ["Ferry"],
  summary: "Whether AISStream is configured (no credentials)",
  responses: {
    200: {
      description: "Provider availability",
      content: json(
        envelope(z.object({ configured: z.boolean(), provider: z.literal("AISStream") }))
      ),
    },
    ...errors,
  },
});
registry.registerPath({
  method: "get",
  path: "/ferry/{id}/live-position",
  tags: ["Ferry"],
  summary: "On-demand current AIS snapshot for the crossing's vessel",
  description:
    "Checks crossing ownership. Reads the crossing's server-resolved MMSI (`vesselMmsi`, see GET /ferry/{id}/vessel); a crossing without one is resolved from its vessel name first, and stays `unresolved` when no unambiguous ship is found. An `mmsi` query parameter from an older client is accepted and ignored. One open lookup per user and two per instance, beyond that `busy`. Returns noSignal after 15 seconds without a usable message; receipt time is not observation time.",
  request: {
    params,
    query: z.object({
      mmsi: z
        .string()
        .optional()
        .describe("Ignored since 2026-11-22; kept so older clients are not refused"),
    }),
  },
  responses: {
    200: {
      description: "Snapshot or explicit unavailable status",
      content: json(
        envelope(
          z.object({
            status: z.enum([
              "ok",
              "notConfigured",
              "noSignal",
              "unavailable",
              "busy",
              "unresolved",
            ]),
            position: z
              .object({
                mmsi: z.string(),
                vesselName: z.string().nullable(),
                lat: z.number(),
                lon: z.number(),
                speedKnots: z.number().nullable(),
                courseDegrees: z.number().nullable(),
                receivedAt: z.string(),
                observedAt: z.string().nullable(),
              })
              .nullable(),
          })
        )
      ),
    },
    ...errors,
    429: { description: "Rate limited" },
  },
});
