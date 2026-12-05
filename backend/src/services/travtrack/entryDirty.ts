import { dbLogger } from "../../utils/logger";

/**
 * A saved, edited or deleted flight, lodging stay, cruise stop or trip is zone evidence for the
 * travel-local day (ADR 0004 §3, §7): it can move the windows of every date it covers and of the
 * days its evidence carries over. So every write marks the UTC days it covers, plus one day
 * before and eight after (`travtrack_dirty_days`, the same span a stored point marks), dirty.
 *
 * One home, called by the `$allOperations` hook in `db.ts` — a write through Prisma cannot skip
 * it, which a call in each of the ~150 write sites could not promise. A raw SQL write to one of
 * these tables would bypass it; `entryDirty.writePaths.test.ts` fails on one.
 *
 * Not imported from `dirtyDays.ts` and given its client as an argument: `db.ts` loads this file.
 */

const DAY_MS = 86_400_000;
const DAYS_BEFORE = 1;
const DAYS_AFTER = 8;
/** Dates outside this are bad data, not evidence; they would only make a series of centuries. */
const MIN_MS = Date.UTC(1900, 0, 1);
const MAX_MS = Date.UTC(2200, 0, 1);

const WRITE_OPERATIONS: ReadonlySet<string> = new Set([
  "create",
  "createMany",
  "createManyAndReturn",
  "update",
  "updateMany",
  "upsert",
  "delete",
  "deleteMany",
]);
const SINGLE_OPERATIONS: ReadonlySet<string> = new Set(["update", "upsert", "delete"]);
const CREATE_OPERATIONS: ReadonlySet<string> = new Set([
  "create",
  "createMany",
  "createManyAndReturn",
]);

/** Fields of each model that carry an instant or calendar date of the entry. */
const INSTANT_KEYS: Record<string, readonly string[]> = {
  Flight: ["departureTime", "arrivalTime"],
  LodgingStay: ["checkInDate", "checkOutDate", "checkInAt", "checkOutAt"],
  CruiseStop: ["date", "stopDate", "arrivalUtc", "departureUtc", "arrivalTime", "departureTime"],
  Cruise: ["startDate", "endDate"],
  // The days the user typed for a trip, each anchored by a zone: evidence of kind `trip` (§4 row 4).
  Trip: ["startDay", "endDay"],
  // A lodging carries no instant itself; deleting it deletes its stays with it.
  Lodging: [],
};

/** The keys an instant is read under, in a row or in nested write data (a cruise carries its stops'). */
const collectKeys = (model: string): readonly string[] =>
  model === "Cruise"
    ? [...INSTANT_KEYS.Cruise, ...INSTANT_KEYS.CruiseStop]
    : model === "Lodging"
      ? INSTANT_KEYS.LodgingStay
      : INSTANT_KEYS[model];

/** Further fields whose change moves the evidence: the zones, and what excludes a stay. */
const EVIDENCE_KEYS: Record<string, readonly string[]> = {
  Flight: ["depTimezone", "arrTimezone", "depTimeSemantics"],
  LodgingStay: ["stayZone", "status"],
  CruiseStop: ["stopZone", "isAtSea"],
  Cruise: ["stops", "stopZone", "isAtSea"],
  Trip: ["startZone", "endZone"],
  Lodging: [],
};

/** The prisma delegate name of each model. */
const DELEGATE: Record<string, string> = {
  Flight: "flight",
  LodgingStay: "lodgingStay",
  CruiseStop: "cruiseStop",
  Cruise: "cruise",
  Trip: "trip",
  Lodging: "lodging",
};

type Row = Record<string, unknown>;
export type Span = { fromMs: number; untilMs: number };

/** What the hook needs of a client: a transaction or the base client. */
export interface EntryDirtyClient {
  $executeRaw(query: TemplateStringsArray, ...values: unknown[]): Promise<number>;
}

type Delegate = {
  findUnique(a: unknown): Promise<Row | null>;
  findMany(a: unknown): Promise<Row[]>;
};

const asMs = (v: unknown): number | null => {
  if (v instanceof Date) return v.getTime();
  if (typeof v === "string") {
    const ms = Date.parse(v);
    return Number.isNaN(ms) ? null : ms;
  }
  return null;
};

/** Every instant under a model's instant keys in `value`, however deep (nested creates, `{ set }`). */
function collect(value: unknown, keys: readonly string[], out: number[]): void {
  if (Array.isArray(value)) {
    for (const v of value) collect(v, keys, out);
    return;
  }
  if (value === null || typeof value !== "object" || value instanceof Date) return;
  for (const [key, inner] of Object.entries(value as Row)) {
    if (keys.includes(key)) {
      const direct = asMs(inner);
      const set = inner && typeof inner === "object" ? asMs((inner as Row).set) : null;
      const ms = direct ?? set;
      if (ms !== null) out.push(ms);
    } else {
      collect(inner, keys, out);
    }
  }
}

/** Whether a write to `model` can move zone evidence at all. */
export function marksEntryDays(model: string | undefined, operation: string): boolean {
  return model !== undefined && model in INSTANT_KEYS && WRITE_OPERATIONS.has(operation);
}

/** Every key written anywhere in `value` (nested creates included). */
function keysOf(value: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const v of value) keysOf(v, out);
  else if (value !== null && typeof value === "object" && !(value instanceof Date)) {
    for (const [k, v] of Object.entries(value as Row)) {
      out.add(k);
      keysOf(v, out);
    }
  }
  return out;
}

/**
 * Whether the write can move zone evidence: a create or delete always (a cruise only when it
 * carries or removes its stops or dates), an update only when it names an instant, a zone or the
 * status. An edited note or price marks nothing.
 */
function touchesEvidence(model: string, operation: string, args: Row): boolean {
  if (operation === "delete" || operation === "deleteMany") return true;
  const written = keysOf([args.data, args.create, args.update]);
  const relevant = [...INSTANT_KEYS[model], ...EVIDENCE_KEYS[model]];
  if (CREATE_OPERATIONS.has(operation) && model !== "Cruise" && model !== "Lodging") return true;
  return relevant.some((k) => written.has(k));
}

/** The rows a write is about to change or remove, read before it runs. */
export async function readBefore(
  client: unknown,
  model: string,
  operation: string,
  args: Row
): Promise<Row[]> {
  if (CREATE_OPERATIONS.has(operation)) return [];
  // `deleteMany()` / `updateMany(...)` without a `where` change every row of every account.
  const where = args.where ?? {};
  if (!touchesEvidence(model, operation, args)) return [];
  const delegate = (client as Record<string, Delegate>)[DELEGATE[model]];
  const select: Row = Object.fromEntries(INSTANT_KEYS[model].map((k) => [k, true]));
  if (model === "CruiseStop") select.cruise = { select: { userId: true } };
  else select.userId = true;
  if (model === "Lodging") {
    select.stays = { select: Object.fromEntries(INSTANT_KEYS.LodgingStay.map((k) => [k, true])) };
  }
  if (model === "Cruise") {
    select.stops = {
      select: { date: true, stopDate: true, arrivalUtc: true, departureUtc: true },
    };
  }
  if (SINGLE_OPERATIONS.has(operation)) {
    const row = await delegate.findUnique({ where, select });
    return row ? [row] : [];
  }
  return delegate.findMany({ where, select });
}

/** The statuses the evidence reader keeps: it excludes a stay only when it is `cancelled`. */
const LIVE_STAY_STATUSES: ReadonlySet<string> = new Set(["scheduled", "in_progress", "completed"]);

/**
 * A bulk write that sets only a stay's `status` to a live one, on rows its own `where` already
 * limits to live statuses, moves no day: the travel-day timeline reads `status != cancelled` and
 * nothing else of it. The status sweep does exactly this every five minutes; marking dirty days
 * for it re-derived the account's days for nothing. The `where` is the guard, not a pre-read: a
 * row cancelled in between does not match it. Anything else (into or out of `cancelled`, a write
 * by id) still marks.
 */
function statusOnlyKeepsEvidence(model: string, operation: string, args: Row): boolean {
  if (model !== "LodgingStay" || operation !== "updateMany") return false;
  const data = args.data as Row | undefined;
  if (!data || Object.keys(data).join() !== "status") return false;
  if (typeof data.status !== "string" || !LIVE_STAY_STATUSES.has(data.status)) return false;
  const status = (args.where as Row | undefined)?.status;
  if (typeof status === "string") return LIVE_STAY_STATUSES.has(status);
  const list = (status as { in?: unknown } | undefined)?.in;
  return Array.isArray(list) && list.length > 0 && list.every((v) => LIVE_STAY_STATUSES.has(v));
}

/** The instants of one entry row: its own fields and, for a cruise, its stops'. */
function instantsOfRow(model: string, row: Row): number[] {
  const out: number[] = [];
  collect(row, collectKeys(model), out);
  return out;
}

/** Longest covered span marked as one run; a longer one marks the days around each instant instead. */
const MAX_RUN_DAYS = 380;
/** Distinct instants marked one by one for a write whose entries are far apart. */
const MAX_POINT_SPANS = 200;

/**
 * The spans to mark for an account's instants: one run from the first to the last when they lie
 * within a year (a lodging stay covers every day between), otherwise the days around each
 * distinct instant, so a bogus date (1900, 2199) cannot make a series of centuries.
 */
function spansOf(instants: number[]): Span[] {
  const valid = instants.filter((ms) => ms >= MIN_MS && ms <= MAX_MS);
  if (valid.length === 0) return [];
  const from = Math.min(...valid);
  const until = Math.max(...valid);
  if (until - from <= MAX_RUN_DAYS * DAY_MS) return [{ fromMs: from, untilMs: until }];
  const days = [...new Set(valid.map((ms) => Math.floor(ms / DAY_MS)))].sort((x, y) => x - y);
  if (days.length > MAX_POINT_SPANS) {
    dbLogger.warn({
      operation: "entry_dirty_clamped",
      message: `a write names ${days.length} distant days; the first ${MAX_POINT_SPANS} are marked`,
    });
  }
  return days.slice(0, MAX_POINT_SPANS).map((d) => ({ fromMs: d * DAY_MS, untilMs: d * DAY_MS }));
}

type Owned = { userId: string; instants: number[] };

async function ownerOfCruise(client: unknown, cruiseId: unknown): Promise<string | null> {
  if (typeof cruiseId !== "string") return null;
  const row = await (client as Record<string, Delegate>).cruise.findUnique({
    where: { id: cruiseId },
    select: { userId: true },
  });
  return typeof row?.userId === "string" ? row.userId : null;
}

function connectedCruiseId(data: Row | undefined): unknown {
  const cruise = data?.cruise as { connect?: { id?: unknown } } | undefined;
  return data?.cruiseId ?? cruise?.connect?.id;
}

/** Groups the instants of a write by account: before-rows, then the values it writes. */
async function ownedInstants(
  client: unknown,
  model: string,
  operation: string,
  args: Row,
  before: Row[],
  result: unknown
): Promise<{ owned: Owned[]; unresolved: boolean }> {
  const owned = new Map<string, number[]>();
  const add = (userId: string, ms: number[]) =>
    owned.set(userId, [...(owned.get(userId) ?? []), ...ms]);
  const ownerOf = (row: Row | undefined): string | null => {
    const direct = row?.userId;
    if (typeof direct === "string") return direct;
    const cruise = row?.cruise as Row | undefined;
    return typeof cruise?.userId === "string" ? cruise.userId : null;
  };
  let unresolved = false;
  for (const row of before) {
    const userId = ownerOf(row);
    if (userId) add(userId, instantsOfRow(model, row));
    else unresolved = true;
  }
  // What the write puts in: the new row's values (create/update data, an upsert's both halves).
  const written = [args.data, args.create, args.update].filter((d) => d !== undefined);
  const beforeOwners = [...owned.keys()];
  if (written.length > 0 && !CREATE_OPERATIONS.has(operation) && beforeOwners.length > 0) {
    // An update of existing rows (a bulk one may span accounts): the new values land on each owner.
    const instants: number[] = [];
    collect(written, collectKeys(model), instants);
    for (const userId of beforeOwners) add(userId, instants);
  } else if (written.length > 0 && operationWrites(args)) {
    // A bulk create can hold rows of several accounts: each row is its own entry.
    const entries: Row[] = Array.isArray(args.data) ? (args.data as Row[]) : [args];
    for (const entry of entries) {
      const instants: number[] = [];
      collect(
        Array.isArray(args.data) ? entry : [entry.data, entry.create, entry.update],
        collectKeys(model),
        instants
      );
      const data = (Array.isArray(args.data) ? entry : (entry.data ?? entry.create)) as
        Row | undefined;
      let userId: string | null =
        ownerOf(Array.isArray(result) ? undefined : (result as Row | undefined)) ??
        ownerOf(data) ??
        ownerOf(args.create as Row | undefined) ??
        [...owned.keys()][0] ??
        null;
      if (!userId && model === "CruiseStop") {
        userId = await ownerOfCruise(
          client,
          connectedCruiseId(data) ?? connectedCruiseId(args.create as Row | undefined)
        );
      }
      if (userId) add(userId, instants);
      else unresolved = true;
    }
  }
  const out = [...owned].map(([userId, instants]) => ({ userId, instants }));
  return { owned: out, unresolved };
}

const operationWrites = (args: Row): boolean =>
  args.data !== undefined || args.create !== undefined || args.update !== undefined;

/**
 * Marks the days a finished write covers dirty (`before` from `readBefore`). Inside a transaction
 * a failure is thrown, so the write and its marks commit or roll back together; outside one the
 * write is already committed, so a failure is logged at error level, never dropped.
 */
export async function markEntryWrite(
  client: EntryDirtyClient,
  model: string,
  operation: string,
  args: Row,
  before: Row[],
  result: unknown,
  inTransaction: boolean
): Promise<void> {
  try {
    if (!touchesEvidence(model, operation, args)) return;
    // A bulk update that reports zero rows changed nothing: no owner to find, nothing to mark.
    // The reported count, not the pre-read: a row may match between the two.
    if (operation === "updateMany" && (result as { count?: unknown } | null)?.count === 0) return;
    if (statusOnlyKeepsEvidence(model, operation, args)) return;
    const { owned, unresolved } = await ownedInstants(
      client,
      model,
      operation,
      args,
      before,
      result
    );
    if (unresolved) {
      dbLogger.warn({
        operation: "entry_dirty_owner_unresolved",
        message: `${model}.${operation}: the account of the written entry is unknown`,
      });
    }
    for (const { userId, instants } of owned) {
      for (const span of spansOf(instants)) await markSpanDirty(client, userId, span);
    }
  } catch (error) {
    if (inTransaction) throw error;
    dbLogger.error({
      operation: "entry_dirty_failed",
      message: `${model}.${operation}: travel days not marked dirty`,
      error: { name: error instanceof Error ? error.name : typeof error },
    });
  }
}

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/**
 * Marks the UTC days of `span`, one before and eight after, dirty for every projection — only
 * inside the range the account holds TravTrack points for: a day outside it has no windows to
 * move, and the clamp bounds the work whatever date an entry carries.
 */
export async function markSpanDirty(
  client: EntryDirtyClient,
  userId: string,
  span: Span
): Promise<void> {
  const from = dayOf(Math.max(MIN_MS, span.fromMs - DAYS_BEFORE * DAY_MS));
  const to = dayOf(Math.min(MAX_MS, span.untilMs + DAYS_AFTER * DAY_MS));
  await client.$executeRaw`
    WITH bounds AS (
      SELECT min(t)::date AS lo, max(t)::date AS hi FROM travtrack_points WHERE user_id = ${userId}
    )
    INSERT INTO travtrack_dirty_days (user_id, day, version, done)
    SELECT ${userId}, d::date, 1, 0
      FROM bounds,
           generate_series(GREATEST(${from}::date, bounds.lo), LEAST(${to}::date, bounds.hi),
                           interval '1 day') AS d
     WHERE bounds.lo IS NOT NULL
    ON CONFLICT (user_id, day)
    DO UPDATE SET version = travtrack_dirty_days.version + 1, done = 0`;
}
