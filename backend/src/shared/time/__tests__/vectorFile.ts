import fs from "fs";
import path from "path";
import { z } from "zod";

/**
 * Loads and validates `shared/time/vectors.json` at the repository root —
 * the contract the server, the web mirror and the Companion are all held to
 * (ADR 0002 D5). The file lives OUTSIDE `backend/` and `frontend/` on
 * purpose: neither tree owns it, and it is not copied into the image.
 *
 * The zod schema below restates `shared/time/vectors.schema.json` for this
 * runner. `vectors.test.ts` pins the two against each other (op names and
 * error codes), so a format change that lands in one and not the other fails.
 */

export const VECTORS_PATH = path.resolve(__dirname, "../../../../../shared/time/vectors.json");
export const VECTORS_SCHEMA_PATH = path.resolve(
  __dirname,
  "../../../../../shared/time/vectors.schema.json"
);

const utc = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/);
const localIn = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/);
const localOut = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const offset = z.string().regex(/^[+-]\d{2}:\d{2}$/);
const zone = z.string().min(1);

export const VECTOR_ERROR_CODES = [
  "LOCAL_TIME_NONEXISTENT",
  "ZONE_UNKNOWN",
  "VALIDATION_FAILED",
  "TZ_UNRESOLVED",
] as const;
const errorExpect = z.strictObject({ error: z.enum(VECTOR_ERROR_CODES) });

const runner = z.enum(["server", "web", "companion"]);
const base = {
  id: z.string().regex(/^[a-z0-9-]+$/),
  appliesTo: z.array(runner).min(1).optional(),
  note: z.string().optional(),
};
const zonedLocal = z.strictObject({ local: localIn, zone });

const toInstantCase = z.strictObject({
  ...base,
  op: z.literal("toInstant"),
  input: z.strictObject({
    local: localIn,
    zone,
    origin: z.enum(["typed", "machine"]).optional(),
    fold: z.enum(["earlier", "later"]).optional(),
  }),
  expect: z.union([errorExpect, z.strictObject({ utc, offset, ambiguous: z.boolean() })]),
});

const toLocalCase = z.strictObject({
  ...base,
  op: z.literal("toLocal"),
  input: z.strictObject({ utc, zone }),
  expect: z.union([errorExpect, z.strictObject({ local: localOut, offset })]),
});

const localDayCase = z.strictObject({
  ...base,
  op: z.literal("localDay"),
  input: z.strictObject({ utc, zone }),
  expect: z.union([errorExpect, z.strictObject({ day })]),
});

const todayInCase = z.strictObject({
  ...base,
  op: z.literal("todayIn"),
  input: z.strictObject({ now: utc, zone }),
  expect: z.strictObject({ day }),
});

const spanCase = z.strictObject({
  ...base,
  op: z.literal("span"),
  input: z.strictObject({ start: zonedLocal, end: zonedLocal }),
  expect: z.strictObject({
    startUtc: utc,
    endUtc: utc,
    minutes: z.number().int(),
    startDay: day,
    endDay: day,
    dayDiff: z.number().int(),
  }),
});

const floatingDateCase = z.strictObject({
  ...base,
  op: z.literal("floatingDate"),
  input: z.strictObject({ date: z.string() }),
  expect: z.union([errorExpect, z.strictObject({ date: day })]),
});

const displayCase = z.strictObject({
  ...base,
  op: z.literal("display"),
  input: z.strictObject({
    value: z.strictObject({
      utc,
      zone,
      offset,
      local: localOut,
      precision: z.enum(["minute", "day", "month", "year", "unknown"]),
    }),
  }),
  expect: z.strictObject({
    date: z.string().regex(/^\d{4}(-\d{2}(-\d{2})?)?$/),
    time: z
      .string()
      .regex(/^\d{2}:\d{2}$/)
      .nullable(),
    offset: offset.nullable(),
  }),
});

/** Phase-3b backfill rules (server only): a legacy day column. */
const legacyDayCase = z.strictObject({
  ...base,
  op: z.literal("legacyDay"),
  input: z.strictObject({ anchor: utc }),
  expect: z.strictObject({
    day,
    rule: z.enum([
      "utc_midnight",
      "noon_anchor",
      "east_host_midnight",
      "west_host_midnight",
      "ambiguous_host_offset",
    ]),
    ambiguous: z.boolean(),
  }),
});

/** Phase-3b backfill rules: a wall clock stored as fake UTC, read at its place. */
const fakeUtcCase = z.strictObject({
  ...base,
  op: z.literal("fakeUtc"),
  input: z.strictObject({ stored: utc, zone }),
  expect: z.union([errorExpect, z.strictObject({ utc, offset, ambiguous: z.boolean() })]),
});

/** Which occurrence of its repeated wall clock an instant is (forgejo#447, vectors v4). */
const foldOfCase = z.strictObject({
  ...base,
  op: z.literal("foldOf"),
  input: z.strictObject({ utc, zone }),
  expect: z.strictObject({ fold: z.enum(["earlier", "later"]) }),
});

/** Phase-3b backfill rules: who wrote a legacy place visit (Q4). */
const visitWriterCase = z.strictObject({
  ...base,
  op: z.literal("visitWriter"),
  input: z.strictObject({
    stored: utc,
    createdAt: utc,
    zone: zone.nullable(),
    writtenVia: z.string().optional(),
    firstDeviceAt: utc.optional(),
  }),
  expect: z.strictObject({
    writer: z.enum(["web", "companion", "unknown"]),
    rule: z.string(),
    utc: utc.nullable(),
    precision: z.enum(["minute", "day", "unknown"]),
    day: day.nullable(),
    reason: z.string().nullable(),
  }),
});

/**
 * Travel-local day ops (ADR 0004, vectors v3): inputs are explicit timelines,
 * so the shapes are the pure functions' own types in `shared/time/travelDay.ts`
 * and the runner round-trips them through it.
 */
const looseRecord = z.record(z.string(), z.unknown());
const travelCase = <Op extends string>(op: Op) =>
  z.strictObject({ ...base, op: z.literal(op), input: looseRecord, expect: looseRecord });

export const vectorCase = z.discriminatedUnion("op", [
  toInstantCase,
  toLocalCase,
  localDayCase,
  todayInCase,
  spanCase,
  floatingDateCase,
  displayCase,
  legacyDayCase,
  fakeUtcCase,
  visitWriterCase,
  travelCase("zoneAt"),
  travelCase("travelDay"),
  travelCase("dayWindows"),
  travelCase("tripDay"),
  travelCase("ruleAt"),
  travelCase("zoneChangeNotices"),
  foldOfCase,
]);

export const VECTOR_OPS = [
  "toInstant",
  "toLocal",
  "localDay",
  "todayIn",
  "span",
  "floatingDate",
  "display",
  "legacyDay",
  "fakeUtc",
  "visitWriter",
  "zoneAt",
  "travelDay",
  "dayWindows",
  "tripDay",
  "ruleAt",
  "zoneChangeNotices",
  "foldOf",
] as const;

export const vectorFile = z.strictObject({
  $schema: z.string().optional(),
  version: z.number().int().min(1),
  minTzdata: z.string().regex(/^\d{4}[a-z]$/),
  cases: z.array(vectorCase).min(1),
});

export type VectorCase = z.infer<typeof vectorCase>;
export type VectorFile = z.infer<typeof vectorFile>;

/** Reads and validates the vectors; throws with zod's issues when the file breaks the format. */
export function loadVectors(filePath: string = VECTORS_PATH): VectorFile {
  const parsed = vectorFile.parse(JSON.parse(fs.readFileSync(filePath, "utf8")));
  const ids = parsed.cases.map((c) => c.id);
  const duplicate = ids.find((id, i) => ids.indexOf(id) !== i);
  if (duplicate) throw new Error(`Duplicate vector id: ${duplicate}`);
  return parsed;
}

/** True when this runtime's tzdata is at least the file's `minTzdata` ("2025b" >= "2025a"). */
export function tzdataSatisfies(minTzdata: string, runtime = process.versions.tz): boolean {
  return typeof runtime === "string" && runtime >= minTzdata;
}
