import { randomUUID } from "crypto";
import { mkdir, readFile, writeFile } from "fs/promises";
import { dirname, join } from "path";

import { prisma } from "../../db";
import logger from "../../utils/logger";
import { getTripPhotoDir } from "../../middleware/upload";
import { runHeavyJob } from "../jobs/heavySlot";
import { SHARE_TX_TIMEOUT_MS, propagateWrites, shareSnapshots } from "../sharing/propagate";
import type { ShareEntity } from "../sharing/adapters";
import { recomputeTripStatus } from "../tripStatusService";
import { linkMembers } from "./accept";
import { planAutoAssign, reportOf, type AutoAssignment, type AutoTrip } from "./autoAssignPlan";
import { readUserScope } from "./context";
import { computeTripSuggestions, invalidateTripSuggestions, loadAnswered } from "./engine";
import { addDays, storedDay, todayIn } from "./time";
import type { LinkableDomain } from "./types";

/**
 * Auto-assign, the I/O half (rule: `autoAssignPlan.ts`). Two callers:
 *
 * - the one-time stock job (`scripts/autoAssignTrips.ts`): DRY RUN first, a write only with
 *   `confirmed: true`, every link recorded in an undo log;
 * - the nightly sweep (`jobs/autoAssignScheduler.ts`): the same rule over entries that ended in
 *   the last `RECENT_DAYS` only, so the stock is never touched without the owner's confirmation.
 *
 * Links go through `linkMembers`, which propagates into shared trips: the other account gets its
 * usual pending confirmation and nothing is ever written into its data directly. Idempotent: a
 * linked entry is no longer trip-less, so a second run plans nothing for it.
 */
export const RECENT_DAYS = 30;

const SHARE_ENTITY: Record<LinkableDomain, ShareEntity> = {
  flight: "flight",
  rail: "rail",
  bus: "bus",
  ferry: "ferry",
  rental: "rental",
  cruise: "cruise",
  lodging: "lodgingStay",
  place: "placeVisit",
  roadtrip: "roadtrip",
  tour: "tour",
};

async function loadAutoTrips(userId: string): Promise<AutoTrip[]> {
  const rows = await prisma.trip.findMany({
    where: {
      userId,
      status: { not: "cancelled" },
      startDate: { not: null },
      endDate: { not: null },
    },
    select: { id: true, startDate: true, endDate: true, shareGroupId: true },
  });
  return rows.flatMap((t) =>
    t.startDate && t.endDate
      ? [
          {
            id: t.id,
            startDay: storedDay(t.startDate),
            endDay: storedDay(t.endDate),
            shared: t.shareGroupId !== null,
          },
        ]
      : []
  );
}

const excludedPath = (userId: string): string => join(logDir(), `excluded-${userId}.json`);

/** Entries whose auto link the owner took back: never linked again by any run. */
async function readExcluded(userId: string): Promise<Set<string>> {
  try {
    return new Set(JSON.parse(await readFile(excludedPath(userId), "utf8")) as string[]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return new Set();
    throw error;
  }
}

async function planFor(
  userId: string,
  sinceDay?: string
): Promise<{ plan: AutoAssignment[]; truncated: boolean }> {
  const [{ entries, truncated }, trips, excluded, answered] = await Promise.all([
    computeTripSuggestions(userId),
    loadAutoTrips(userId),
    readExcluded(userId),
    loadAnswered(userId),
  ]);
  // An assignment the account dismissed is an answer: that entry stays off that trip.
  const dismissed = new Set(
    answered
      .filter((d) => d.status === "dismissed" && (d.kind === "assign" || d.kind === "extend"))
      .flatMap((d) => d.memberKeys.map((key) => `${d.targetId}|${key}`))
  );
  const plan = planAutoAssign(entries, trips, { sinceDay }).filter(
    (a) => !excluded.has(a.entry.key) && !dismissed.has(`${a.tripId}|${a.entry.key}`)
  );
  return { plan, truncated };
}

/** What a run would link — writes nothing. */
export async function dryRunAutoAssign(userId: string) {
  const { plan, truncated } = await planFor(userId);
  // A truncated read means the report may miss entries: say so instead of showing a clean total.
  return { ...reportOf(plan), truncated };
}

export interface UndoItem {
  domain: LinkableDomain;
  id: string;
  key?: string;
  tripId: string;
  shared: boolean;
}
interface UndoLog {
  runId: string;
  userId: string;
  at: string;
  mode: "stock" | "ongoing";
  items: UndoItem[];
}

const RUN_ID = /^[0-9a-f-]{36}$/;
const logDir = (): string => join(dirname(getTripPhotoDir()), "auto-assign");
const logPath = (runId: string): string => join(logDir(), `${runId}.json`);

async function writeLog(log: UndoLog): Promise<void> {
  await mkdir(logDir(), { recursive: true });
  await writeFile(logPath(log.runId), JSON.stringify(log, null, 2), { mode: 0o600 });
}

export interface AutoAssignResult {
  runId: string | null;
  linked: number;
  sharedLinked: number;
  skipped: number;
}

async function apply(
  userId: string,
  mode: UndoLog["mode"],
  sinceDay?: string
): Promise<AutoAssignResult> {
  const { plan, truncated } = await planFor(userId, sinceDay);
  if (truncated && mode === "stock") {
    throw new Error("The entry read was truncated; the stock plan would be incomplete");
  }
  const runId = randomUUID();
  const items: UndoItem[] = [];
  let skipped = 0;
  for (const a of plan) {
    const domain = a.entry.domain as LinkableDomain;
    try {
      // One entry per transaction: an entry someone moved meanwhile (stale) skips itself
      // without undoing the others.
      await prisma.$transaction(
        (tx) =>
          linkMembers(tx, userId, a.tripId, [
            {
              key: a.entry.key,
              domain,
              id: a.entry.id,
              label: a.entry.label,
              startDay: a.entry.startDay,
              endDay: a.entry.endDay,
              planned: false,
            },
          ]),
        { timeout: SHARE_TX_TIMEOUT_MS, maxWait: 5_000 }
      );
      items.push({ domain, id: a.entry.id, key: a.entry.key, tripId: a.tripId, shared: a.shared });
      // Logged after every link, so a crash mid-run still leaves everything undoable.
      await writeLog({ runId, userId, at: new Date().toISOString(), mode, items });
    } catch (error) {
      skipped++;
      logger.warn(
        { operation: "auto_assign_skip", key: a.entry.key, error },
        "Auto-assign skipped"
      );
    }
  }
  if (items.length > 0) {
    invalidateTripSuggestions(userId);
    for (const tripId of new Set(items.map((i) => i.tripId))) await recomputeTripStatus(tripId);
  }
  return {
    runId: items.length > 0 ? runId : null,
    linked: items.length,
    sharedLinked: items.filter((i) => i.shared).length,
    skipped,
  };
}

/** The stock: only with the owner's confirmation, in the heavy slot. */
export async function applyAutoAssignStock(
  userId: string,
  options: { confirmed: boolean }
): Promise<AutoAssignResult> {
  if (options.confirmed !== true) {
    throw new Error("Auto-assign of the stock needs confirmation; run the dry run first");
  }
  const done = await runHeavyJob("autoAssignStock", () => apply(userId, "stock"));
  if (!done.ran) throw new Error("Another heavy job is running; try again later");
  return done.value;
}

/** The ongoing rule: entries that ended in the last `RECENT_DAYS`; the caller holds the slot. */
export async function autoAssignRecent(userId: string): Promise<AutoAssignResult> {
  const { profileZone } = await readUserScope(userId);
  return apply(userId, "ongoing", addDays(todayIn(profileZone), -RECENT_DAYS));
}

/** Takes a run back: each entry still on the trip it was given goes back to no trip. */
export async function undoAutoAssign(
  userId: string,
  runId: string
): Promise<{ restored: number; kept: number }> {
  if (!RUN_ID.test(runId)) throw new Error("Invalid run id");
  const log = JSON.parse(await readFile(logPath(runId), "utf8")) as UndoLog;
  if (log.userId !== userId) throw new Error("This run belongs to another account");
  let restored = 0;
  for (const item of log.items) {
    restored += await prisma.$transaction((tx) => unlinkAndPropagate(tx, userId, item), {
      timeout: SHARE_TX_TIMEOUT_MS,
      maxWait: 5_000,
    });
  }
  const keys = log.items.flatMap((i) => (i.key ? [i.key] : []));
  if (keys.length > 0) {
    const excluded = await readExcluded(userId);
    keys.forEach((k) => excluded.add(k));
    await mkdir(logDir(), { recursive: true });
    await writeFile(excludedPath(userId), JSON.stringify([...excluded]), { mode: 0o600 });
  }
  invalidateTripSuggestions(userId);
  for (const tripId of new Set(log.items.map((i) => i.tripId))) await recomputeTripStatus(tripId);
  return { restored, kept: log.items.length - restored };
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/** Leaves the trip and tells the other side of a shared trip in the same transaction. */
async function unlinkAndPropagate(
  tx: Tx,
  userId: string,
  item: UndoLog["items"][number]
): Promise<number> {
  const domain = item.domain;
  const entity = SHARE_ENTITY[domain];
  const where = { id: item.id, userId, tripId: item.tripId };
  const data = { tripId: null };
  const before = await shareSnapshots(tx, entity, [item.id]);
  let result: number;
  switch (domain) {
    case "flight":
      result = (await tx.flight.updateMany({ where, data })).count;
      break;
    case "rail":
      result = (await tx.railJourney.updateMany({ where, data })).count;
      break;
    case "bus":
      result = (await tx.busJourney.updateMany({ where, data })).count;
      break;
    case "ferry":
      result = (await tx.ferryJourney.updateMany({ where, data })).count;
      break;
    case "rental":
      result = (await tx.rentalBooking.updateMany({ where, data })).count;
      break;
    case "cruise":
      result = (await tx.cruise.updateMany({ where, data })).count;
      break;
    case "lodging":
      result = (await tx.lodgingStay.updateMany({ where, data })).count;
      break;
    case "place":
      result = (await tx.placeVisit.updateMany({ where, data })).count;
      break;
    case "roadtrip":
    case "tour":
      result = (
        await tx.tripRoute.updateMany({
          where: { ...where, kind: domain === "tour" ? "tour" : "roadtrip" },
          data,
        })
      ).count;
      break;
  }
  if (result > 0) await propagateWrites(tx, userId, entity, [item.id], before);
  return result;
}
