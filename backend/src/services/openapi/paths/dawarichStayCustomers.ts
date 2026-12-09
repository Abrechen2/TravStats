import { z } from "zod";
import { registry } from "../registry";
import { errorContent } from "./shared";

const customerHit = z.object({
  key: z.string(),
  name: z.string(),
  address: z.string().nullable(),
  source: z.enum(["plugin", "calendar", "mail"]),
  sourceName: z
    .string()
    .nullable()
    .describe("The plugin's name, the calendar's label or the sender's domain"),
  why: z.object({
    code: z.enum(["candidate", "name", "address", "distance", "sameDay"]),
    distanceM: z.number().int().nullable(),
  }),
  lat: z.number().nullable(),
  lon: z.number().nullable(),
  placeId: z
    .string()
    .nullable()
    .describe("A plugin customer that is already a place of the account"),
  pluginRef: z
    .object({ pluginId: z.string(), externalRef: z.string() })
    .nullable()
    .describe("A plugin candidate stored on the stay; send it back as `pluginRef` on accept"),
  purpose: z.enum(["private", "business"]).nullable(),
});

registry.registerPath({
  method: "get",
  path: "/dawarich-stays/customers/search",
  tags: ["Dawarich"],
  summary: 'Search the account\'s own customers for a stay ("Kunde wählen")',
  description:
    "Searches only what the server already holds: accepted suggestion-plugin places and the plugin candidates stored on the stay, calendar events kept in stay evidence, and mail intake headers. Calls no plugin, calendar, mailbox or geocoder; the stay's position is compared in-process. Without `q` only hits near the stay (500 m) or on its day (+-12 h) and the stay's own plugin candidates come back. At most 30 hits, best first; `truncated` says when more matched. Nothing is written: choosing a hit fills the review form, and the accept is the existing one.",
  request: {
    query: z.object({
      q: z
        .string()
        .max(100)
        .optional()
        .describe("Case-insensitive, matched against name and address"),
      stayId: z
        .string()
        .uuid()
        .optional()
        .describe("Adds nearness, same-day and the stay's candidates"),
    }),
  },
  responses: {
    200: {
      description: "Account-scoped result",
      content: {
        "application/json": {
          schema: z.object({
            success: z.literal(true),
            data: z.object({ hits: z.array(customerHit), truncated: z.boolean() }),
          }),
        },
      },
    },
    400: { description: "Neither `q` nor `stayId`, or a malformed value", content: errorContent },
    404: { description: "Not the caller's finding", content: errorContent },
    429: { description: "Too many requests", content: errorContent },
  },
});
