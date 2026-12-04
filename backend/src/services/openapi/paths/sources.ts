/**
 * "Quellen & Automatik" (spec 2026-12-04-sources-and-automation.md, phase 2): the
 * whole board in one answer. Bare response family. Stored state only.
 */
import { z } from "zod";
import { registry } from "../registry";
import { SOURCE_CARD_IDS, SOURCE_COLUMNS, SOURCE_REASON_CODES } from "../../../shared/sourcesBoard";

const tags = ["Settings"];
const reason = z.enum(SOURCE_REASON_CODES);
const time = z.string().datetime().nullable();

const card = z.object({
  id: z.enum(SOURCE_CARD_IDS),
  column: z.enum(SOURCE_COLUMNS as [string, ...string[]]),
  state: z.enum(["ready", "idle", "error", "unknown", "info", "demo"]),
  code: reason.describe("The sentence's stable code; copy `sources:<code>` on the web"),
  values: z
    .record(z.string(), z.union([z.string(), z.number()]))
    .describe("What the sentence names: a count, a host, a failure kind, a readiness check id"),
  idleReason: reason
    .nullable()
    .describe("`code` while the card is not active (idle, error, unknown, demo); null when active"),
  fix: z
    .string()
    .nullable()
    .describe("The settings address that changes it; null when the account cannot"),
  lastSuccessAt: time.describe("The source's last stored successful read"),
  lastErrorAt: time.describe("The source's last stored failure"),
});

export const sourcesOverviewSchema = z.object({
  generatedAt: z.string().datetime(),
  demo: z.boolean().describe("The shared demo account: its source cards read `demo`"),
  cards: z.array(card),
  setup: z
    .object({
      calendarSources: z.number().int(),
      calendarBusinessRule: z.boolean(),
      mailConnected: z.boolean(),
      mailboxWithoutAuthserv: z.boolean(),
      plugins: z.number().int(),
      photosConnected: z.boolean(),
      phoneUnpaired: z.boolean(),
      travTrackHeld: z.boolean(),
    })
    .describe("What the guided setup plans from"),
});

registry.registerPath({
  method: "get",
  path: "/sources/overview",
  summary: "The sources & automation board: every source, rule and outcome with its state",
  description:
    "One card per source (calendar, mail, plugins, TravTrack, photos, chains), rule and outcome, " +
    "each with its state, a stable reason code and the setting that fixes it. Computed from stored " +
    "state only — each source's last written status, the readiness checks and the calendar " +
    "evidence cache — never by reading a source or running the suggestion engine. A fact group " +
    "that cannot be read makes its cards `unknown` (`reason.unreadable`), never empty.",
  tags,
  responses: {
    200: {
      description: "The board",
      content: { "application/json": { schema: sourcesOverviewSchema } },
    },
  },
});
