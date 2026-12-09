/**
 * OpenAPI paths for the Companion's backed-up settings (`/app-settings`) and its anonymous
 * usage ping (`/app-ping`). Its own file because `settings.ts` sits at the 800-line limit.
 */
import { z } from "zod";

import { registry } from "../registry";
import { errorContent } from "./shared";

const settingsTag = ["Settings"];
const badInput = { description: "Invalid input", content: errorContent };

const scoutIgnoredField = z
  .array(z.string())
  .describe("Opaque ids the Companion's scout ignores; the client merges lists by union");
const appSettingsResponse = z.object({
  prefs: z.record(z.string(), z.unknown()).nullable(),
  updatedAt: z.string().nullable(),
  photoScoutIgnored: scoutIgnoredField,
  screenshotScoutIgnored: scoutIgnoredField,
  deviceSwitches: z.record(z.string(), z.boolean()),
});

registry.registerPath({
  method: "get",
  path: "/app-settings",
  summary: "The Companion's backed-up settings",
  description:
    "The calling account's app preferences blob and the scout ignore lists and per-device " +
    "switches stored beside it. An account that stored none gets `prefs: null` and empty lists.",
  tags: settingsTag,
  responses: {
    200: {
      description: "App settings",
      content: { "application/json": { schema: appSettingsResponse } },
    },
  },
});

registry.registerPath({
  method: "put",
  path: "/app-settings",
  summary: "Save the Companion's settings",
  description:
    "Name `prefs` (a JSON object, at most 32 KB) and/or `photoScoutIgnored` / " +
    "`screenshotScoutIgnored` (at most 5000 ids of 200 characters) / `deviceSwitches` (at most " +
    "100 boolean switches). A field the body leaves out is never touched, so an app that only " +
    "knows `prefs` cannot wipe the others. At least one must be named.",
  tags: settingsTag,
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            prefs: z.record(z.string(), z.unknown()).optional(),
            photoScoutIgnored: scoutIgnoredField.optional(),
            screenshotScoutIgnored: scoutIgnoredField.optional(),
            deviceSwitches: z.record(z.string(), z.boolean()).optional(),
            updatedAt: z.string().optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: "Saved",
      content: { "application/json": { schema: appSettingsResponse } },
    },
    400: badInput,
    403: { description: "Not permitted", content: errorContent },
  },
});

registry.registerPath({
  method: "post",
  path: "/app-ping",
  summary: "The Companion's anonymous usage ping",
  description:
    "Relayed to the stats receiver's `POST /v1/app-ping` only when the instance's " +
    "usage-statistics consent is granted; never stored or logged. Always 204 for a valid body, " +
    "forwarded or not. Ten a user and hour.",
  tags: settingsTag,
  request: {
    body: {
      content: {
        "application/json": {
          schema: z.object({
            install_id: z.string(),
            app_version: z.string(),
            platform: z.enum(["ios", "android"]),
            locale: z.enum(["de", "en"]),
            paired: z.boolean(),
            features_used: z.array(z.string()),
            location_enabled: z.boolean(),
            push_enabled: z.boolean(),
            reported_at: z.string(),
          }),
        },
      },
    },
  },
  responses: {
    204: { description: "Accepted" },
    400: badInput,
    403: { description: "Not permitted", content: errorContent },
    429: { description: "Too many pings", content: errorContent },
  },
});

registry.registerPath({
  method: "delete",
  path: "/app-ping",
  summary: "Withdraw the Companion's anonymous usage ping",
  description:
    "Relayed to the stats receiver's `DELETE /v1/app-install/{id}` under the same instance " +
    "consent as `POST /app-ping`; never stored or logged. Always 204 for a valid body.",
  tags: settingsTag,
  request: {
    body: {
      content: { "application/json": { schema: z.object({ install_id: z.string() }) } },
    },
  },
  responses: {
    204: { description: "Accepted" },
    400: badInput,
    403: { description: "Not permitted", content: errorContent },
    429: { description: "Too many pings", content: errorContent },
  },
});
