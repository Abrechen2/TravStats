import { z } from "zod";
import { timeValueSchema } from "../../../shared/time/wire";
import { registry } from "../registry";
import { prismaColumns } from "../prismaColumns";
import { errorContent } from "./shared";
import { jobStartedSchema } from "./jobs";
import { stayReviewSchema } from "../../../schemas/dawarichStays";
const scanTimes = z.object({
  startedAt: timeValueSchema.nullable(),
  finishedAt: timeValueSchema.nullable(),
  leaseUntil: timeValueSchema.nullable(),
  dataThrough: timeValueSchema.nullable(),
  windowStart: timeValueSchema.nullable(),
  windowEnd: timeValueSchema.nullable(),
});
const tags = ["Dawarich"];
/** The scan row as answered: `provider` (the last scan's source) stays server-side. */
const { provider: _scanProvider, ...scanColumns } = prismaColumns("DawarichStayScan");
const failure = {
  description: "Invalid input, inaccessible finding, absent connection, or concurrent operation",
  content: errorContent,
};
const staySource = z.object({
  kind: z.enum(["smartList", "plugin", "calendar", "travtrack", "dawarich"]),
  id: z.string().nullable(),
  name: z.string().nullable(),
});
const stay = z.object({
  times: z.object({
    startAt: timeValueSchema.nullable(),
    endAt: timeValueSchema.nullable(),
    sourceStartAt: timeValueSchema.nullable(),
    sourceEndAt: timeValueSchema.nullable(),
    detectedAt: timeValueSchema.nullable(),
    resolvedAt: timeValueSchema.nullable(),
  }),
  ...prismaColumns("DawarichStay"),
  evidence: z
    .object({
      zone: z.string().optional().describe("IANA zone the finding's local times were read in"),
      coveredBy: z
        .record(z.string(), z.unknown())
        .optional()
        .describe("The logbook entry that covers the finding (`covered` status)"),
      explanation: z
        .object({
          code: z.string().describe("Dotted lower-camel code, e.g. `stay.stop`, `stay.dwell`"),
          params: z
            .record(z.string(), z.union([z.string(), z.number()]))
            .describe("Scalar parameters the client words the code with (minutes, radiusM, …)"),
        })
        .optional()
        .describe("Why the finding exists, as a code plus parameters (TravTrack findings)"),
      uncertainties: z
        .array(z.string())
        .optional()
        .describe("Stable codes for what the finding could not establish, e.g. `stopInferred`"),
      visit: z
        .object({
          durationMs: z.number(),
          observedMs: z.number(),
          inferredMs: z.number(),
          gaps: z.number().int(),
          minimumStopMs: z.number(),
          distanceM: z.number().nullable().optional(),
          venue: z
            .object({
              name: z.string().nullable().optional(),
              source: z.string().optional(),
              osmRef: z.string().nullable().optional(),
              type: z.string().nullable().optional(),
              category: z.string().nullable().optional(),
              isArea: z.boolean().optional(),
              resolved: z.boolean().optional(),
              brand: z.unknown().optional(),
            })
            .passthrough(),
          alternatives: z.array(z.unknown()).optional(),
          lookup: z.object({ geocoder: z.string(), venues: z.string() }).partial().optional(),
        })
        .passthrough()
        .optional()
        .describe("The stop and the venue chosen (a TravTrack visit finding)"),
      coverUndone: z
        .unknown()
        .optional()
        .describe("Present once the user took a `covered` finding back"),
    })
    .passthrough()
    .describe(
      "What the finding was derived from. Open-ended: unknown keys are ignored by clients; the keys named here are the ones a client may read"
    ),
  visit: z.object({ id: z.string(), placeId: z.string() }).nullable().optional(),
  beforeSourceSwitch: z
    .literal(true)
    .optional()
    .describe("Only on a TravTrack finding made before the account's last source switch"),
  source: staySource.optional().describe("The most specific source of the finding"),
  sources: z
    .array(staySource)
    .optional()
    .describe(
      "Every source of the finding, most specific first: smart lists, plugins, calendar, provider"
    ),
});
const response = (schema: z.ZodTypeAny) => ({
  description: "Account-scoped result",
  content: { "application/json": { schema: z.object({ success: z.literal(true), data: schema }) } },
});
registry.registerPath({
  method: "get",
  path: "/dawarich-stays",
  tags,
  summary: "Own location-history suggestions and retained decisions",
  description:
    "Conservative stationary clusters; not proof of GPS measurement or overnight accommodation. Original evidence and corrected times remain separate. Up to 200 most recent rows per status, whether or not the finding names a trip (a visit outside any trip, e.g. a customer visit, is listed like any other). `covered` lists findings resolved because the logbook already holds them (forgejo#439, the rule photo findings share): a place visit within venue reach (400 m, 150 m for a restaurant, shop or service area) on the stay's local day (±1 when overnight), a lodging stay within 250 m over that day, or a flight from or to an airport within 1 km that day — on the stay's trip or on none; `evidence.coveredBy` names that record, and `POST /dawarich-stays/{id}/reopen` takes it back. Reading `pending` re-judges first: newly covered findings close, a covered one whose record is gone opens again. With the account's `staySuggestions.enabled` setting off, `pending` answers an empty list, nothing is resolved, and accept/reject/scan are refused with `STAY_SUGGESTIONS_DISABLED` (409); stored rows are kept.",
  request: {
    query: z.object({
      status: z.enum(["pending", "accepted", "rejected", "covered", "invalidated"]).optional(),
      from: z.string().optional().describe("ISO instant: only stays ending at or after it"),
      to: z.string().optional().describe("ISO instant: only stays starting at or before it"),
      source: z
        .string()
        .optional()
        .describe(
          "Only findings with this source: `smartList:<id>`, `plugin:<id>`, `plugin`, `calendar`, `travtrack` or `dawarich`. Up to 200 matches among the 2000 newest rows; `meta.truncated` says when cut"
        ),
    }),
  },
  responses: { 200: response(z.array(stay)) },
});
registry.registerPath({
  method: "get",
  path: "/dawarich-stays/settings",
  tags,
  summary: "Consent, own-connection availability and persistent last scan outcome",
  responses: {
    200: response(
      z
        .object({
          ...scanColumns,
          times: scanTimes,
          connected: z.boolean(),
          source: z
            .literal("travtrack")
            .describe(
              "Present only when the scan reads TravTrack (provider `travtrack`); absent, it reads the own Dawarich connection"
            ),
          visitLookupRetryAt: z
            .string()
            .datetime()
            .describe(
              "Present only while the venue lookup behind TravTrack stop suggestions did not answer (Photon or Overpass) and waits until this time before asking again; absent while it works"
            ),
          visitLookupWaiting: z
            .number()
            .int()
            .describe(
              "Present with `visitLookupRetryAt`: how many stops wait for the venue lookup to answer"
            ),
          placesEnabled: z.boolean(),
          pausedReason: z
            .enum([
              "suggestionsDisabled",
              "disabled",
              "placesDisabled",
              "connectionMissing",
              "travTrackDisabled",
            ])
            .nullable()
            .describe(
              "`suggestionsDisabled`: the account switched stay suggestions off (forgejo#306). `travTrackDisabled`: the source is TravTrack and the server's TravTrack is off"
            ),
          nextScanAt: z.string().datetime().nullable(),
          result: z.string().nullable(),
        })
        .partial()
    ),
  },
});
registry.registerPath({
  method: "patch",
  path: "/dawarich-stays/settings",
  tags,
  summary: "Explicit per-account opt-in, separate from Immich and country days",
  description:
    "Switching `enabled` on also switches `marketEnabled` and `venueEnabled` on, unless the " +
    "request names them (forgejo#318: places are detected as whole areas by default). " +
    "Switching `enabled` off switches both off. While the scan stays on, either area switch " +
    "keeps whatever was last set. Since 2.8 `marketEnabled` and `venueEnabled` no longer gate " +
    "anything: area recognition (markets and venues) runs whenever the stay scan runs. The " +
    "fields and the `enableMarkets`/`enableVenues` calls stay for installed app versions.",
  request: {
    body: {
      content: {
        "application/json": {
          schema: z
            .object({
              enabled: z.boolean().optional(),
              marketEnabled: z.boolean().optional(),
              venueEnabled: z.boolean().optional(),
            })
            .strict()
            .refine(
              (v) =>
                v.enabled !== undefined ||
                v.marketEnabled !== undefined ||
                v.venueEnabled !== undefined
            ),
        },
      },
    },
  },
  responses: {
    200: response(z.object({ ...scanColumns, times: scanTimes })),
    403: {
      description:
        "TRAVTRACK_DISABLED: consent through TravTrack while the server's TravTrack is off (revoking is always allowed)",
      content: errorContent,
    },
    409: failure,
  },
});
registry.registerPath({
  method: "post",
  path: "/dawarich-stays/scan",
  tags,
  summary: "Start a bounded asynchronous scan, optionally including opted-in market discovery",
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({ lookbackDays: z.number().int().min(1).max(30).default(7) }).strict(),
        },
      },
    },
  },
  description:
    "Requires opt-in, the Places domain and the user's own connection. Hiding Places pauses scans without deleting consent or findings. A cross-process lease excludes overlapping scans; errors and partial upstream results remain visible. Scheduled scans run every six hours at :15 UTC. Market discovery requires separate consent: approximate grid regions are sent to Overpass, never point sequences, times or ids. Public map data is cached; missing/failed coverage remains visible. Only confirmation creates a visit.",
  responses: {
    202: {
      description: "Poll /jobs/{jobId}",
      content: { "application/json": { schema: jobStartedSchema } },
    },
    409: failure,
    429: failure,
  },
});
registry.registerPath({
  method: "post",
  path: "/dawarich-stays/visits/scan",
  tags,
  summary: "Ask the last days' TravTrack stops about venues now (job)",
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({ lookbackDays: z.number().int().min(1).max(30).default(7) }).strict(),
        },
      },
    },
  },
  description:
    "TravTrack accounts with stay suggestions on, the Places domain and the scan consent. A stop on a venue becomes a pending finding whose evidence names the stop's duration (observed and assumed time), the building chosen and its sub-venue as an alternative; a stop an own place covers becomes a visit of that place. Nothing is accepted. The job's result carries the run's counts and, in `failed`, the lookups a provider did not answer, by reason (`places`, `venues`).",
  responses: {
    202: {
      description: "Poll /jobs/{jobId}",
      content: { "application/json": { schema: jobStartedSchema } },
    },
    403: { description: "TRAVTRACK_DISABLED", content: errorContent },
    409: failure,
    429: failure,
  },
});
registry.registerPath({
  method: "get",
  path: "/dawarich-stays/choices",
  tags,
  summary: "Own places and trips for reviewing a finding",
  description:
    "At most 2000 places (by name) and 500 trips (newest first); `q` narrows both by name, and `truncated` says when a list was cut.",
  request: { query: z.object({ q: z.string().max(200).optional() }) },
  responses: {
    200: response(
      z.object({
        places: z.array(
          z.object({ id: z.string(), name: z.string(), lat: z.number(), lon: z.number() })
        ),
        trips: z.array(z.object({ id: z.string(), name: z.string() })),
        truncated: z.object({ places: z.boolean(), trips: z.boolean() }),
      })
    ),
  },
});
registry.registerPath({
  method: "post",
  path: "/dawarich-stays/{id}/accept",
  tags,
  summary: "Confirm a corrected stay, reusing or creating one visit atomically",
  description:
    "A TravTrack finding is claimed, its evidence re-checked against the history as it is now, and published under the account's TravTrack lock. Accepting an accepted finding answers it again (no second visit). 409 `SUGGESTION_ACCEPT_IN_PROGRESS`: another accept of it is being published — retry. 409 `EVIDENCE_INVALIDATED`: its history no longer holds it; the finding is invalidated before this answer. 409 `HISTORY_CHANGED`: the history kept changing while it was accepted — the finding stays open; retry. 409 `EVIDENCE_UNVERIFIABLE`: its evidence cannot be checked right now (map data missing) — the finding stays open. 403 `TRAVTRACK_DISABLED`: TravTrack is off on this server; the finding stays pending and can still be rejected. 404 `SUGGESTION_NOT_FOUND`: a TravTrack finding that went with the location history it came from while it was being accepted. A finding that does not exist answers a code-less 404, as it always did. A Dawarich finding is accepted as before, without a re-check.",
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: { content: { "application/json": { schema: stayReviewSchema } } },
  },
  responses: {
    200: response(stay),
    400: failure,
    403: { description: "TRAVTRACK_DISABLED", content: errorContent },
    404: failure,
    409: failure,
    422: failure,
  },
});
registry.registerPath({
  method: "post",
  path: "/dawarich-stays/{id}/reject",
  tags,
  summary: "Dismiss a finding and retain it for subsequent deduplication",
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    200: {
      description: "Dismissed",
      content: { "application/json": { schema: z.object({ success: z.literal(true) }) } },
    },
    404: failure,
    409: failure,
  },
});
registry.registerPath({
  method: "post",
  path: "/dawarich-stays/{id}/reopen",
  tags,
  summary: "Take a covered finding back",
  description:
    'Undo for `covered` (forgejo#439): pending again, and the "already recorded" rule never closes it a second time (`evidence.coverUndone`). 404 `STAY_NOT_COVERED` when no covered finding of the caller has that id.',
  request: { params: z.object({ id: z.string().uuid() }) },
  responses: {
    200: {
      description: "Pending again",
      content: { "application/json": { schema: z.object({ success: z.literal(true) }) } },
    },
    404: failure,
  },
});

// ---- "KI fragen" (forgejo#439 phase 2) -----------------------------------------
const disclosure = z
  .object({
    serviceId: z.enum(["aiSuggestionHelp", "mapMatching"]),
    host: z.string(),
    provider: z.string(),
    location: z.enum(["cloud", "lan"]),
    fields: z.array(z.string()),
    pointCount: z.number().int(),
    privacyZonesApplied: z.boolean().nullable(),
  })
  .describe("What the request WOULD send; nothing was sent");
registry.registerPath({
  method: "get",
  path: "/dawarich-stays/ai-help/availability",
  tags,
  summary: "Whether the 'KI fragen' button may show",
  description:
    "Available only while the admin switched the catalogue entry `aiSuggestionHelp` on (off by default), the internet switch is on and a model is usable for the account (a local Ollama counts). `reason` names the first gate that refuses.",
  responses: {
    200: response(
      z.object({
        available: z.boolean(),
        reason: z
          .enum(["serviceOff", "internetOff", "noProvider"])
          .nullable()
          .describe("Null while available"),
      })
    ),
  },
});
registry.registerPath({
  method: "post",
  path: "/dawarich-stays/{id}/ai-help",
  tags,
  summary: "Ask the model which candidate an ambiguous stay was (advice only)",
  description:
    "Sends the candidate names, the distance to the nearest candidate, the dwell, names of the account's places within 1 km and the local day — never a coordinate or a point. Answers a ranked choice with a reason; nothing is written. Without a confirmation for the current target (`provider@host`) the answer is 409 `CONFIRMATION_REQUIRED` with `disclosure`, and nothing is sent; `mode: always` stores the confirmation for that target. Failures answer `AI_HELP_FAILED` with `reason`: 409 for setup (`serviceOff`, `internetOff`, `noProvider`, `notAmbiguous`, `providerConsent`, `providerOff`), 502 for `unreachable`, `providerError`, `badAnswer`, 504 for `timeout`.",
  request: {
    params: z.object({ id: z.string().uuid() }),
    body: {
      content: {
        "application/json": {
          schema: z.object({
            confirmation: z
              .object({ mode: z.enum(["once", "always"]), target: z.string() })
              .optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: response(
      z.object({
        answer: z.object({
          ranking: z.array(z.object({ name: z.string(), reason: z.string() })),
        }),
        provider: z.object({
          kind: z.string(),
          model: z.string(),
          host: z.string(),
          location: z.enum(["cloud", "lan"]),
        }),
      })
    ),
    409: {
      description: "Confirmation required (with `disclosure`) or a setup refusal",
      content: {
        "application/json": {
          schema: z.object({
            error: z.string(),
            code: z.string(),
            disclosure: disclosure.optional(),
          }),
        },
      },
    },
    502: failure,
    504: failure,
  },
});

registry.registerPath({
  method: "get",
  path: "/inbox",
  tags: ["Inbox"],
  summary: "One yes/no queue of the inbox",
  description:
    "The open questions of one queue, read through the same service the web inbox uses: `documentLinks` (documents with link proposals; id = document id), `entries` (changes members of a shared trip made, held for confirmation; id = pending item id), `mailIntake` (mailbox-scan candidates; id = candidate id), `friends` (connection and comparison requests; id = friend key). `at` is null where the queue keeps no time. The ids are what `POST /inbox/bulk` takes for that kind.",
  request: {
    query: z.object({ kind: z.enum(["documentLinks", "entries", "mailIntake", "friends"]) }),
  },
  responses: {
    200: response(
      z.array(
        z.object({
          kind: z.enum(["documentLinks", "entries", "mailIntake", "friends"]),
          id: z.string(),
          title: z.string(),
          subtitle: z.string().nullable(),
          at: z.string().nullable(),
        })
      )
    ),
    400: failure,
  },
});

registry.registerPath({
  method: "post",
  path: "/inbox/bulk",
  tags: ["Inbox"],
  summary: "Answer several inbox items at once",
  description:
    "Each item goes through its kind's own accept or reject and is answered on its own. `accept` takes only what needs no input (a flight update as proposed, a stay finding that names its place); the rest is `skipped` with `needsInput` and stays. The queue kinds `documentLinks` (id: the document's), `entries` (id: a pending shared-trip change item; accept only without a conflict, downgrade or delete), `mailIntake` (id: a candidate; accept starts ONE import job for all accepted mails and every `done` carries its `jobId`; it spends one hit of the per-user mailbox-connect budget shared with the single-item import, over it the items are `skipped` with `RATE_LIMITED`) and `friends` (id: the friend key) take the ids `GET /inbox` lists; a friend request is never accepted in bulk (`skipped`, reason `CONFIRMATION_REQUIRED`: accepting shares the caller's data, answered per item), declining is allowed. Plugin archive proposals are never part of a bulk answer. Rate-limited (10 a minute).",
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            action: z.enum(["accept", "reject"]),
            items: z
              .array(
                z.object({
                  kind: z.enum([
                    "review",
                    "trips",
                    "updates",
                    "photos",
                    "dawarich",
                    "location",
                    "documentLinks",
                    "entries",
                    "mailIntake",
                    "friends",
                  ]),
                  id: z.string(),
                })
              )
              .min(1)
              .max(200),
          }),
        },
      },
      required: true,
    },
  },
  responses: {
    200: response(
      z.object({
        results: z.array(
          z.object({
            kind: z.string(),
            id: z.string(),
            outcome: z.enum(["done", "skipped", "failed"]),
            reason: z.string().optional(),
            undoable: z.literal(true).optional(),
            jobId: z
              .string()
              .optional()
              .describe("mailIntake accept: the one import job all accepted mails share"),
          })
        ),
        summary: z.object({
          done: z.number().int(),
          skipped: z.number().int(),
          failed: z.number().int(),
        }),
      })
    ),
    400: failure,
  },
});
