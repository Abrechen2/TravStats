/**
 * The trip-suggestion inbox (owner decision 2026-09-26): one engine across
 * every readable domain proposes new trips, links to existing trips, trip
 * extensions and visits to own places. Nothing is stored but the answer.
 */

import { z } from "zod";

import { registry } from "../registry";
import { errorContent } from "./shared";
import { acceptBodySchema } from "../../../routes/tripSuggestions";

const badInput = { description: "Invalid input", content: errorContent };
const stale = {
  description:
    "`TRIP_SUGGESTION_STALE`: the suggestion changed or does not exist — reload. " +
    "`TRIP_SUGGESTIONS_DISABLED`: the account has trip suggestions switched off",
  content: errorContent,
};
const tags = ["Trips"];
const day = z.string().describe("Local calendar day, YYYY-MM-DD");

const member = z.object({
  key: z.string().describe("`domain:id`"),
  domain: z.enum(["flight", "rail", "cruise", "lodging", "place", "roadtrip", "tour"]),
  id: z.string(),
  label: z.string(),
  operator: z.string().optional().describe("Airline, operator, provider or cruise line"),
  airlineIata: z.string().optional(),
  startDay: day,
  endDay: day,
  planned: z.boolean(),
});

const suggestion = z.object({
  id: z.string().describe("Digest of kind, target and member set — changes when they do"),
  kind: z.enum(["new_trip", "assign", "extend", "place_visit"]),
  startDay: day,
  endDay: day,
  nights: z.number().int().nullable().describe("Nights away; null for a place visit"),
  planned: z.boolean().describe("Every member is still ahead"),
  destination: z.string().nullable(),
  signals: z.array(z.enum(["pnr", "home_loop", "continuity", "package"])),
  zoneUnknown: z
    .number()
    .int()
    .describe("Entries whose place had no known time zone; their day may be one off (ADR 0002)"),
  members: z.array(member),
  trip: z
    .object({
      id: z.string(),
      name: z.string(),
      startDay: day.nullable(),
      endDay: day.nullable(),
    })
    .optional(),
  newSpan: z.object({ startDay: day, endDay: day }).optional(),
  place: z.object({ id: z.string(), name: z.string() }).optional(),
  anchor: z
    .object({
      key: z.string(),
      domain: member.shape.domain,
      label: z.string(),
      tripId: z.string().nullable(),
    })
    .optional(),
  distanceM: z.number().int().optional(),
  expanded: z
    .literal(true)
    .optional()
    .describe("Re-asked once: a dismissed proposal over these days grew past double its length"),
  purpose: z
    .literal("business")
    .optional()
    .describe(
      "Proposed as a business trip: every anchor member is business (an incidental stop — " +
        "restaurant, shop, fuel, cafe, parking — does not count), or business evidence backs it " +
        "and no anchor member is anything else. Accepting sets `category = business`"
    ),
  name: z
    .string()
    .optional()
    .describe(
      "Business class only: the suggested trip name, towns of the visits plus the visit type " +
        '("Dienstreise Sonthofen – Landeck: Wartung"). Never a customer name. Accepting without ' +
        "`name` uses it"
    ),
  evidence: z
    .object({ calendar: z.number().int(), plugin: z.number().int() })
    .optional()
    .describe("Business class only: calendar events (business rule) and plugin visits behind it"),
  visitTypes: z.array(z.string()).optional().describe("Visit types, most frequent first, max 2"),
  customers: z
    .array(z.string())
    .optional()
    .describe("Customers of the backing visits, for the card only (max 3)"),
  mixed: z
    .literal(true)
    .optional()
    .describe("Backed customer days beside an anchor member that is not business: no category"),
  older: z
    .literal(true)
    .optional()
    .describe(
      "Only with `?all=1`: a place-only assign/extend that ended more than 365 days ago. Never " +
        "an open card or in `/count`; answered like any other suggestion"
    ),
  calendarDays: z
    .array(
      z.object({
        day: z.string().describe("Local day, YYYY-MM-DD"),
        events: z
          .array(
            z.object({
              title: z.string(),
              calendar: z.string().describe("Collection name (CalDAV) or feed label"),
              allDay: z.boolean(),
              from: z.string().nullable().describe("Local HH:mm in the profile zone; null all-day"),
              until: z.string().nullable().describe("Local HH:mm; null all-day"),
            })
          )
          .max(6),
        more: z.number().int().describe("Events of the day beyond the six listed"),
        visits: z
          .array(z.object({ key: z.string(), domain: z.string(), label: z.string() }))
          .describe("Members of this suggestion on this day — what accepting attaches"),
      })
    )
    .max(14)
    .optional()
    .describe(
      "Calendar-backed cards only (`evidence.calendar > 0`), when the server's evidence cache " +
        "covers the span: first day − 1 to last day + 1, at most 14 days. Business calendars of " +
        "the account itself; never sent to a plugin or logged. Absent: no strip (yet), not empty"
    ),
});

/** Cards the account's purpose switches hide (spec 2026-12-01): counted, never silently gone. */
const hidden = z
  .object({
    business: z.number().int().describe("Business-class cards hidden by the business switch"),
    private: z.number().int().describe("Private-class cards hidden by the private switch"),
    noEvidence: z
      .number()
      .int()
      .describe(
        "Business-class cards hidden because `requireEvidence` found no calendar/plugin visit"
      ),
  })
  .describe("Absent while the master switch is off");

const workSetup = z
  .object({
    calendarBusinessRule: z
      .boolean()
      .describe("An enabled calendar source under a rule with purpose business exists"),
    plugin: z.boolean().describe("An enabled suggestion plugin exists"),
    calendarUnavailable: z
      .enum(["pending", "readFailed"])
      .nullable()
      .optional()
      .describe(
        "Set when the calendar could not be read (yet): business evidence is unknown, not none. " +
          "pending = the first read is still running, readFailed = the last read failed"
      ),
  })
  .describe(
    "Whether the account can back a business trip at all — the settings row names what is missing"
  );

registry.registerPath({
  method: "get",
  path: "/trip-suggestions",
  summary: "Trip suggestions across every domain",
  description:
    "An absence from home becomes a `new_trip` with at least one night away and two trip-less " +
    "entries; trip-less entries inside (±1 day) an existing trip become `assign`, those stretching " +
    "it `extend` (with `newSpan`); an own place within 1 km of a stay, port or station with no " +
    "visit then becomes `place_visit`. Answered proposals stay gone until their member set changes " +
    "by more than half. Rail and roadtrip entries appear only while the instance shows them. " +
    "`home` says how home was known: `history`, `estimated` (most-visited flown airport) or " +
    "`missing` (only flight-detected journeys can then be proposed). With the account's " +
    "`tripSuggestions.enabled` setting off, nothing is computed: the list is empty with " +
    "`disabled: true`, `/count` answers 0, and accept/dismiss are refused with " +
    "`TRIP_SUGGESTIONS_DISABLED` (409). Stored answers are kept for when it is switched back on. " +
    "Inside the master, `tripSuggestions.purposes` narrows by class (spec 2026-12-01): business " +
    "when a calendar event under a business rule or a plugin visit lies on a day of the run (±1), " +
    "or every anchor member is business; everything else is private. A business new trip needs a " +
    "backed night away (a stay of its own or a night TravTrack saw away), else it is a day visit " +
    "and no trip. A hidden card is counted in `hidden`; it can be neither accepted nor dismissed. " +
    "At most three open cards are listed (engine and TravTrack together); `?all=1` lists every " +
    "candidate plus the older place-only links (`older: true`, counted in `older`).",
  tags,
  request: {
    query: z.object({
      all: z
        .enum(["1", "true"])
        .optional()
        .describe('"Alle anzeigen": no cap, older links included'),
    }),
  },
  responses: {
    200: {
      description: "Up to 200 suggestions, newest first",
      content: {
        "application/json": {
          schema: z.object({
            success: z.literal(true),
            data: z.object({
              suggestions: z.array(suggestion),
              total: z.number().int(),
              older: z
                .number()
                .int()
                .optional()
                .describe(
                  "Place-only links older than 365 days, kept out of the open cards and `total`"
                ),
              home: z
                .enum(["history", "estimated", "missing"])
                .nullable()
                .describe("null while the account has trip suggestions switched off"),
              truncated: z.boolean(),
              disabled: z
                .boolean()
                .describe(
                  "The account switched trip suggestions off (forgejo#306): the engine did not " +
                    "run and the list is empty, not measured empty"
                ),
              hidden: hidden.optional(),
              workSetup,
            }),
          }),
        },
      },
    },
  },
});

registry.registerPath({
  method: "get",
  path: "/trip-suggestions/count",
  summary: "How many trip suggestions are open",
  tags,
  responses: {
    200: {
      description: "The inbox badge's number",
      content: {
        "application/json": {
          schema: z.object({
            success: z.literal(true),
            data: z.object({ count: z.number().int(), hidden: hidden.optional() }),
          }),
        },
      },
    },
  },
});

const idParam = z.object({ id: z.string().describe("The suggestion's id, URL-encoded") });

registry.registerPath({
  method: "post",
  path: "/trip-suggestions/{id}/accept",
  summary: "Accept a trip suggestion",
  description:
    "One transaction: creates the trip (or widens the existing one) and links every chosen " +
    "member, or records the visit — and the answer. A member that moved meanwhile rolls it all back.",
  tags,
  request: {
    params: idParam,
    body: { content: { "application/json": { schema: acceptBodySchema } } },
  },
  responses: {
    200: {
      description: "What was created or linked",
      content: {
        "application/json": {
          schema: z.object({
            success: z.literal(true),
            data: z.object({
              tripId: z.string().nullable(),
              placeVisitId: z.string().nullable(),
              linked: z.number().int(),
            }),
          }),
        },
      },
    },
    400: badInput,
    409: stale,
  },
});

registry.registerPath({
  method: "post",
  path: "/trip-suggestions/{id}/dismiss",
  summary: "Dismiss a trip suggestion",
  description:
    "Remembered by its days: a later proposal overlapping them stays quiet unless it grows past double (then asked once, `expanded`).",
  tags,
  request: { params: idParam },
  responses: {
    200: {
      description: "Dismissed",
      content: {
        "application/json": {
          schema: z.object({
            success: z.literal(true),
            data: z.object({ dismissed: z.boolean() }),
          }),
        },
      },
    },
    409: stale,
  },
});

registry.registerPath({
  method: "post",
  path: "/trip-suggestions/rejections/reset",
  summary: "Forget every dismissed trip suggestion",
  description:
    "The engine's and TravTrack's dismissals of this account are deleted, so each period may be asked again.",
  tags,
  responses: {
    200: {
      description: "Reset",
      content: {
        "application/json": {
          schema: z.object({
            success: z.literal(true),
            data: z.object({ reset: z.number().int() }),
          }),
        },
      },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/trip-suggestions/dismissals/undo",
  summary: "Take back dismissals by proposal id",
  description:
    "The bulk reject's undo: the engine dismissals of the named proposals are forgotten, so they " +
    "come back. Accepted answers and TravTrack decisions are not touched.",
  tags,
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({ ids: z.array(z.string().min(1).max(200)).min(1).max(200) }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "Undone",
      content: {
        "application/json": {
          schema: z.object({
            success: z.literal(true),
            data: z.object({ undone: z.number().int() }),
          }),
        },
      },
    },
  },
});
