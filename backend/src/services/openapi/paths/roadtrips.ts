/**
 * Roadtrips (2.7, design 2026-09-24) and the tour/roadtrip switch.
 *
 * A roadtrip is a `TripRoute` with `kind = "roadtrip"`, so its legs, tracks,
 * routing and geometry are the `/tours/{routeId}/…` endpoints documented in
 * `./tours.ts` and `./tourTracks.ts`. This module covers only what is new:
 * the list, the detail with stations and their stays, creation, the station
 * list, and moving a row between the two pages.
 */

import { roadtripStationTimesSchema, stayTimesSchema } from "../../../schemas/times";
import { z } from "zod";

import { workoutTimesSchema } from "../../../schemas/times";
import { roadtripDayFieldShape, todayField } from "../entryDayFields";
import { registry } from "../registry";
import { errorContent, routingFields, timeRefused } from "./shared";
import { tourLeg, tourRoute } from "./tours";
import { createRoadtripSchema, kindSwitchSchema, stationsSchema } from "../../../schemas/roadtrip";
import {
  STORED_ROADTRIP_VEHICLES,
  STATION_STATES,
  TOUR_ACTIVITIES,
} from "../../../shared/tour/roadtrip";
import { TRACK_SOURCES } from "../../../schemas/tour";
import { expenseSchema, roadtripCostsSchema } from "../../../schemas/expense";

const idParams = z.object({ id: z.string().uuid() });
const routeIdParams = z.object({ routeId: z.string().uuid() });

const roadtripNights = registry.register(
  "RoadtripNights",
  z
    .object({
      stayNights: z
        .number()
        .int()
        .describe("Nights at linked stays — the same figure the lodging statistics hold"),
      freeNights: z.number().int().describe("Nights at stations with no accommodation record"),
      nights: z.number().int(),
      nightsKnown: z
        .boolean()
        .describe("False once any overnight station's length is not actually known"),
      placesSlept: z.number().int().describe("Distinct stays plus free stations"),
      nightsByStyle: z
        .object({
          pitch: z.number().int().describe("Free stations — no accommodation record"),
          campsite: z.number().int().describe("Linked stays at a house of type campsite"),
          lodging: z.number().int().describe("Linked stays at any other house"),
        })
        .describe(
          "The same nights by where they were slept (forgejo#260); the three add up to `nights`."
        ),
      unknownLengthStations: z
        .number()
        .int()
        .describe(
          "Overnight stations whose length is not known — the reason `nightsKnown` is false. " +
            "Counted, never turned into a guessed number of nights."
        ),
    })
    .openapi("RoadtripNights")
);

const roadtripSummary = registry.register(
  "RoadtripSummary",
  z
    .object({
      id: z.string().uuid(),
      kind: z.literal("roadtrip"),
      tripId: z.string().uuid().nullable(),
      tripName: z.string().nullable(),
      name: z.string(),
      mode: z.string(),
      color: z.string().nullable(),
      vehicle: z.enum(STORED_ROADTRIP_VEHICLES).nullable(),
      vehicleName: z.string().nullable(),
      kindAssignedAutomatically: z.boolean(),
      purpose: z
        .enum(["private", "business"])
        .nullable()
        .describe("Private or business; null is unknown"),
      purposeKey: z.string().nullable().describe("The detailed purpose beside the kind"),
      startDate: z.string().datetime().nullable(),
      endDate: z.string().datetime().nullable(),
      distanceKm: z.number(),
      drivenKm: z.number().describe("Legs that are not a ferry"),
      startOdometerKm: z.number().int().nullable(),
      endOdometerKm: z.number().int().nullable(),
      stationCount: z.number().int(),
      points: z
        .array(z.tuple([z.number(), z.number()]))
        .describe("Station coordinates as [lon, lat], in travel order"),
      stations: z
        .array(
          z.object({
            id: z.string().uuid(),
            title: z.string(),
            lat: z.number(),
            lon: z.number(),
            state: z.enum(["stay", "free", "pass"]),
            planned: z
              .boolean()
              .describe("Still ahead on its own calendar (the roadtrip timeline rule); additive."),
          })
        )
        .describe(
          "The placed stations in travel order, for map markers. Never a route correction."
        ),
      nights: z.number().int(),
      stayNights: z.number().int(),
      freeNights: z.number().int(),
      nightsKnown: z.boolean(),
      placesSlept: z.number().int(),
      trackCount: z.number().int(),
      tourCount: z.number().int().describe("Day tours that set out from one of its stations"),
      countries: z
        .array(z.string())
        .describe("ISO alpha-2 codes of the countries its stations stand in"),
      ...roadtripDayFieldShape,
    })
    .openapi("RoadtripSummary")
);

const station = registry.register(
  "RoadtripStation",
  z
    .object({
      id: z.string().uuid(),
      title: z.string(),
      lat: z.number().nullable(),
      lon: z.number().nullable(),
      startDate: z.string().datetime().nullable(),
      endDate: z.string().datetime().nullable(),
      times: roadtripStationTimesSchema,
      notes: z.string().nullable(),
      order: z.number().int().nullable(),
      state: z
        .enum(STATION_STATES)
        .describe(
          "stay = night at a linked stay, free = night without one, pass = no night, " +
            "via = a route correction: the legs run through it, but it is not a station " +
            "(no name needed, no date, left out of every count). The list, the phone and " +
            "the statistics never return a via point; only this roadtrip's own detail does."
        ),
      lodgingStayId: z.string().uuid().nullable(),
      placeId: z
        .string()
        .uuid()
        .nullable()
        .describe("A pass-through only: the caller's own place (POI) it passed"),
      place: z
        .object({
          id: z.string().uuid(),
          name: z.string(),
          localName: z.string().nullable().describe("The name in the place's own script"),
          category: z.string(),
        })
        .nullable(),
      photoCount: z
        .number()
        .int()
        .describe(
          "Trip photos filed at this station (forgejo#139), the cover's internal row left " +
            "out; GET /trips/{tripId}/photos?stopId= lists them. Always 0 on a roadtrip filed " +
            "on no trip — a trip photo needs a trip to belong to."
        ),
      stay: z
        .object({
          id: z.string().uuid(),
          lodgingId: z.string().uuid(),
          lodgingName: z.string(),
          lodgingType: z.string(),
          city: z.string().nullable(),
          country: z.string().nullable(),
          checkIn: z.string().datetime().nullable(),
          checkOut: z.string().datetime().nullable(),
          times: stayTimesSchema,
          nights: z.number().int().nullable(),
          status: z.string(),
        })
        .nullable(),
    })
    .openapi("RoadtripStation")
);

const roadtripDetail = z.object({
  ...roadtripDayFieldShape,
  roadtrip: tourRoute,
  countries: z.array(z.string()),
  trip: z.object({ id: z.string().uuid(), name: z.string() }).nullable(),
  startDate: z.string().datetime().nullable(),
  endDate: z.string().datetime().nullable(),
  nights: roadtripNights,
  stations: z.array(station),
  legs: z.array(tourLeg),
  tours: z.array(
    z.object({
      id: z.string().uuid(),
      name: z.string(),
      activity: z.enum(TOUR_ACTIVITIES).nullable(),
      anchorStopId: z.string().uuid().nullable(),
      distanceKm: z.number(),
      ascentM: z
        .number()
        .nullable()
        .describe("Summed over the recordings; null unless every one carries it"),
      movingSeconds: z
        .number()
        .int()
        .nullable()
        .describe("Summed over the recordings; null unless every one carries it"),
      startedAt: z.string().datetime().nullable(),
      times: workoutTimesSchema,
      source: z.enum(TRACK_SOURCES).nullable().describe("Where the first recording came from"),
    })
  ),
  routingAvailable: z.boolean(),
  routingFailing: routingFields.routingFailing,
  progress: z
    .object({
      phase: z.enum(["past", "current", "planned", "undated"]),
      roadKm: z
        .object({
          recorded: z.number(),
          current: z.number(),
          planned: z.number(),
          unplaced: z.number(),
        })
        .describe(
          "Road km by the timeline rule of GET /stats/insights/roadtrips: recorded = driven " +
            "(its arrival station's day is past), current = today's stage, planned = ahead, " +
            "unplaced = undated on a roadtrip still under way"
        ),
      roadKmBySource: z
        .record(z.string(), z.number())
        .describe("Every road km by what it was measured on: straight | drawn | routed | track"),
      recordedRoadKmBySource: z
        .record(z.string(), z.number())
        .describe("The recorded road km only, by the same sources"),
    })
    .describe("Driven against planned (forgejo#179)"),
  expenses: z.array(expenseSchema).openapi({
    description:
      "This roadtrip's own expenses (forgejo#140); the trip's trip-wide ones are not here.",
  }),
  costs: roadtripCostsSchema,
});

registry.registerPath({
  method: "get",
  path: "/roadtrips",
  summary: "List the caller's roadtrips",
  description:
    "Newest first by the span its stations cover; undated roadtrips last. Nights come " +
    "from the linked stays (never counted a second time) plus the free stations.",
  tags: ["Roadtrips"],
  responses: {
    200: {
      description: "Every roadtrip the caller owns",
      content: {
        "application/json": {
          schema: z.object({ roadtrips: z.array(roadtripSummary), today: todayField }),
        },
      },
    },
  },
});

registry.registerPath({
  method: "post",
  path: "/roadtrips",
  summary: "Create a roadtrip, optionally inside a trip",
  tags: ["Roadtrips"],
  request: { body: { content: { "application/json": { schema: createRoadtripSchema } } } },
  responses: {
    201: {
      description: "Created",
      content: { "application/json": { schema: z.object({ roadtrip: tourRoute }) } },
    },
    400: { description: "Validation failed", content: errorContent },
    404: { description: "Trip not found", content: errorContent },
  },
});

registry.registerPath({
  method: "get",
  path: "/roadtrips/{id}",
  summary: "A roadtrip with its stations, their stays, its legs, its day tours and its costs",
  tags: ["Roadtrips"],
  request: { params: idParams },
  responses: {
    200: {
      description: "The roadtrip",
      content: { "application/json": { schema: roadtripDetail } },
    },
    404: { description: "Not found, or a tour rather than a roadtrip", content: errorContent },
  },
});

registry.registerPath({
  method: "put",
  path: "/roadtrips/{id}/stations",
  summary: "Replace the complete, ordered station list",
  description:
    "Adds, moves, removes and re-links in one write; legs are recomputed in the same " +
    "transaction and keyed by endpoint station. Each station's night is exactly one of " +
    "`stay` (with the caller's own `lodgingStayId`), `free`, `pass` (optionally with the " +
    "caller's own `placeId`; 404 for another account's place) or `via` (a route " +
    "correction with no date and possibly no name; 400 `VIA_POINT_ON_TIMELINE` for a " +
    "trip's timeline stop). A timeline stop " +
    "dropped from the list goes back to its trip rather than being deleted. With " +
    "`expectedStationIds` the write is refused with 409 `ROADTRIP_STATIONS_CHANGED` when " +
    "the stored station set differs from the one the writer read.",
  tags: ["Roadtrips"],
  request: {
    params: idParams,
    body: { content: { "application/json": { schema: stationsSchema } } },
  },
  responses: {
    422: timeRefused,
    200: {
      description: "The roadtrip after the write",
      content: {
        "application/json": {
          schema: z.object({
            roadtrip: tourRoute,
            nights: roadtripNights,
            stations: z.array(station),
            legs: z.array(tourLeg),
          }),
        },
      },
    },
    400: { description: "Validation failed", content: errorContent },
    404: { description: "Roadtrip or stay not found", content: errorContent },
    409: {
      description:
        "`ROADTRIP_STATIONS_CHANGED`: stations were added or removed since `expectedStationIds` " +
        "was read; nothing was written",
      content: errorContent,
    },
  },
});

registry.registerPath({
  method: "patch",
  path: "/tours/{routeId}/kind",
  summary: "Move a row between the tour and roadtrip pages",
  description:
    "Clears the automatic-classification flag. Stay links survive a switch to tour (a " +
    "mistaken switch reversed must not lose them); a tour's anchor does not survive a " +
    "switch to roadtrip.",
  tags: ["Tours", "Roadtrips"],
  request: {
    params: routeIdParams,
    body: { content: { "application/json": { schema: kindSwitchSchema } } },
  },
  responses: {
    200: {
      description: "The row after the switch",
      content: { "application/json": { schema: z.object({ route: tourRoute }) } },
    },
    400: { description: "Validation failed", content: errorContent },
    404: { description: "Not found", content: errorContent },
  },
});

registry.registerPath({
  method: "post",
  path: "/tours/{routeId}/kind/confirm",
  summary: "Keep the kind the 2.7 migration chose",
  tags: ["Tours", "Roadtrips"],
  request: { params: routeIdParams },
  responses: {
    200: {
      description: "The row, no longer flagged",
      content: { "application/json": { schema: z.object({ route: tourRoute }) } },
    },
    404: { description: "Not found", content: errorContent },
  },
});

// ---- The phone's endpoints (companion#12, #13; 2026-09-24) ----

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

registry.registerPath({
  method: "get",
  path: "/roadtrips/active",
  summary: "The roadtrip running on a given day",
  description:
    "The roadtrip whose stations' span covers `date` (the phone's LOCAL date); failing that, " +
    "one that started before it and ended at most three days earlier. Of several, the latest " +
    "started. `roadtrip` is null when none runs — never a guess. `todayStationId` is the " +
    "station whose span covers the day, the one reached last on a travel day.",
  tags: ["Roadtrips"],
  request: { query: z.object({ date: isoDay }) },
  responses: {
    200: {
      description: "The running roadtrip, or null",
      content: {
        "application/json": {
          schema: z.object({
            roadtrip: tourRoute.nullable(),
            stations: z.array(station),
            todayStationId: z.string().uuid().nullable(),
          }),
        },
      },
    },
    400: { description: "Validation failed", content: errorContent },
  },
});

registry.registerPath({
  method: "post",
  path: "/roadtrips/{id}/stations",
  summary: "Append ONE station where the phone stands",
  description:
    "The phone never sends the whole list (that is the web's PUT): it appends. Without a " +
    "`title` the server names the place by reverse geocoding. A free night covers `date` to " +
    "the next day. Idempotent for an outbox: a station of this roadtrip on the same day within " +
    "150 m answers 200 with that station, unchanged, instead of adding a second one. Legs are " +
    "recomputed and routed like a web save. A `stay` night links the caller's stay: the " +
    "station runs to its check-out (the next day when that lies before `date`) and, without a " +
    "`title`, takes the lodging's name.",
  tags: ["Roadtrips"],
  request: {
    params: idParams,
    body: {
      content: {
        "application/json": {
          schema: z.object({
            lat: z.number(),
            lon: z.number(),
            date: isoDay,
            night: z.enum(["pass", "free", "stay"]),
            lodgingStayId: z
              .string()
              .uuid()
              .optional()
              .describe(
                'The caller\'s own stay; required with night "stay" and refused otherwise. ' +
                  "Another account's stay is a 404."
              ),
            title: z.string().optional(),
          }),
        },
      },
    },
  },
  responses: {
    422: timeRefused,
    200: {
      description: "Already there (a resend)",
      content: {
        "application/json": {
          schema: z.object({ station, stations: z.array(station), legs: z.array(tourLeg) }),
        },
      },
    },
    201: {
      description: "Appended",
      content: {
        "application/json": {
          schema: z.object({ station, stations: z.array(station), legs: z.array(tourLeg) }),
        },
      },
    },
    400: { description: "Validation failed", content: errorContent },
    404: { description: "Roadtrip not found", content: errorContent },
  },
});

registry.registerPath({
  method: "delete",
  path: "/roadtrips/{id}/stations/{stationId}",
  summary: "Take ONE station off a roadtrip (the phone's undo)",
  description:
    "Any station of the caller's roadtrip — no column records who made a station, so " +
    '"phone-appended only" cannot be told from the data. A trip\'s timeline stop goes back ' +
    "to its trip (`released: true`); a roadtrip-owned station is deleted. The rest are " +
    "renumbered and the legs recomputed, so its two neighbours are joined by one leg.",
  tags: ["Roadtrips"],
  request: { params: z.object({ id: z.string().uuid(), stationId: z.string().uuid() }) },
  responses: {
    200: {
      description: "The roadtrip's stations and legs after the removal",
      content: {
        "application/json": {
          schema: z.object({
            removed: z.object({
              id: z.string().uuid(),
              released: z
                .boolean()
                .describe("True when the stop stays on its trip's timeline, false when deleted"),
            }),
            stations: z.array(station),
            legs: z.array(tourLeg),
          }),
        },
      },
    },
    404: { description: "Roadtrip or station not found", content: errorContent },
  },
});

registry.registerPath({
  method: "get",
  path: "/roadtrips/{id}/stations/{stationId}/weather",
  summary: "The measured weather of a station's arrival day",
  description:
    "Open-Meteo's measurement for the station's start day at its point, computed per request " +
    "and stored nowhere. Always 200 with an `outcome`: `observed` carries `weather`; " +
    "`timeout`, `rateLimited` and `unavailable` are failures of the weather SERVICE and say " +
    "nothing about the day, so a caller keeps whatever it already shows; `futureOrToday`, " +
    "`noData` and `noLocation` are answers about the station or its day; `disabled` means the " +
    "instance's open data switch is off.",
  tags: ["Roadtrips"],
  request: { params: z.object({ id: z.string().uuid(), stationId: z.string().uuid() }) },
  responses: {
    200: {
      description: "What the lookup came to",
      content: {
        "application/json": {
          schema: z.object({
            outcome: z.enum([
              "observed",
              "noLocation",
              "futureOrToday",
              "noData",
              "timeout",
              "rateLimited",
              "unavailable",
              "disabled",
            ]),
            weather: z
              .object({
                code: z.number().int().describe("WMO weather interpretation code"),
                tMaxC: z.number(),
                tMinC: z.number(),
                precipMm: z.number(),
                day: isoDay,
                lat: z.number(),
                lon: z.number(),
                source: z.literal("open-meteo"),
                fetchedAt: z.string(),
              })
              .nullable(),
          }),
        },
      },
    },
    404: { description: "Roadtrip or station not found", content: errorContent },
  },
});

registry.registerPath({
  method: "get",
  path: "/day-context",
  summary: "The trip and roadtrip station a day belongs to",
  description:
    "What a workout recorded that day should be anchored to (companion#13): the trip whose " +
    "dates cover it (the latest started of several) and the roadtrip station whose span covers " +
    "it (the one reached last on a travel day). Either may be null.",
  tags: ["Roadtrips", "Tours"],
  request: { query: z.object({ date: isoDay }) },
  responses: {
    200: {
      description: "Context",
      content: {
        "application/json": {
          schema: z.object({
            trip: z.object({ id: z.string().uuid(), name: z.string() }).nullable(),
            station: z
              .object({
                id: z.string().uuid(),
                title: z.string(),
                roadtripId: z.string().uuid(),
                roadtripName: z.string(),
              })
              .nullable(),
          }),
        },
      },
    },
    400: { description: "Validation failed", content: errorContent },
  },
});

const roadtripPhoto = z.object({
  key: z.string(),
  kind: z.enum(["linked", "window"]).describe("`window`: only fits the days and the route"),
  source: z.enum(["upload", "immich", "photoprism"]),
  via: z.enum(["station", "stay", "visit", "upload"]),
  url: z.string().describe("Streams the picture; ownership-checked by its own route"),
  caption: z.string().nullable(),
  takenAt: z.string().nullable(),
  lat: z.number().nullable(),
  lon: z.number().nullable(),
  day: z.string().nullable().describe("The calendar day it is grouped under"),
  stationId: z.string().uuid().nullable(),
  stationTitle: z.string().nullable(),
  tripId: z.string().uuid().nullable(),
  tripPhotoId: z.string().uuid().nullable(),
});

registry.registerPath({
  method: "get",
  path: "/roadtrips/{id}/photos",
  summary: "Every photo that belongs to the roadtrip",
  description:
    "Linked photos (stations, stays, visits) and the trip's unfiled uploads taken inside the " +
    "roadtrip's days within 10 km of a station. Photos without a position are never offered " +
    "as window photos. Library candidates come from the per-station suggestion route.",
  tags: ["Roadtrips"],
  request: { params: idParams },
  responses: {
    200: {
      description: "The roadtrip's photos",
      content: {
        "application/json": {
          schema: z.object({
            photos: z.array(roadtripPhoto),
            span: z.object({ from: z.string(), to: z.string() }).nullable(),
            stations: z.array(
              z.object({ id: z.string().uuid(), title: z.string(), day: z.string().nullable() })
            ),
            truncated: z.boolean(),
          }),
        },
      },
    },
    400: { description: "Invalid id", content: errorContent },
    404: { description: "Not found, or a tour rather than a roadtrip", content: errorContent },
  },
});
