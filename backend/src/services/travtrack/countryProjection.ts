/**
 * TravTrack's country days (TravTrack plan E6; review focus 24): the `travtrack`
 * rows of `country_days`, which the passport reads as unconfirmed track
 * countries beside Dawarich's (forgejo#299 — observations never enter the
 * evidence fold). The Dawarich sweep is another source and never touched.
 *
 * Per run up to `PROJECTION_DAYS_PER_RUN` dirty days, oldest first, ONE DAY PER
 * TRANSACTION under the account's TravTrack lock — no ingest or removal can
 * interleave with it:
 *   1. the dirty row's `version` is read;
 *   2. the day `[00:00Z, next 00:00Z)` is read through the derivation read
 *      (E2: every page, anomalies masked, in-flight points marked), with each
 *      device's `CONTEXT_FIXES` beyond either edge as context, so a run
 *      across midnight is masked as in one continuous read. A stored point
 *      that is such context marks the neighbouring day too (`ingest.ts`);
 *   3. in-flight and masked points are dropped, the rest reduced exactly as
 *      the Dawarich sweep reduces its points (`accumulateCountryDays`);
 *   4. the day's `travtrack` rows are replaced (`replaceCountryDays` in this
 *      transaction) — a day read `truncated` is written `partialWindow`;
 *   5. the day is acknowledged only if its `version` is still the one read.
 *      A day marked again meanwhile runs again.
 * A failure rolls the day back whole: the old rows and the dirty mark stay.
 *
 * Only while the instance's TravTrack is on. Switched off, nothing runs and the
 * dirty days wait; removals still delete their days' rows (`projectionRemoval`).
 * Failure kinds go to `travtrack_derivation_state.last_error_kind` from a closed
 * vocabulary — never a message, never a position.
 */
import { prisma } from "../../db";
import logger from "../../utils/logger";
import {
  accumulateCountryDays,
  createCountryDayAccumulator,
  drainCountryDays,
  utcDay,
  type CountryDayObservation,
  type CountryDayRule,
  type DayOf,
  type InFlightTest,
  type KnownAirportTest,
} from "../countryDays/reduce";
import { shiftDate } from "../../shared/time/travelDay";
import { travelDaysOf } from "./travelDay/read";
import { replaceCountryDays, utcMidnight } from "../countryDays/store";
import { buildFlightAirTimeTest } from "../countryDays/flightAirTime";
import { buildKnownAirportTest } from "../countryDays/knownAirports";
import { COUNTRY_DAY_REDUCER_VERSION } from "../dawarich/countryDaySweep";
import { getCountryResolver } from "../geo/countryFromCoordinates";
import { readTravTrackDerivation } from "../locationEvidence/derivationRead";
import { travTrackDerivationAllowed, type DerivationAllowance } from "../locationEvidence/allowed";
import { historyGeneration } from "../locationEvidence/generation";
import { toTimedPosition } from "../locationEvidence/toDetectorInput";
import {
  ackDirtyDay,
  contextWindow,
  COUNTRY_DAYS_BIT,
  markAllPointDaysDirty,
  pendingDirtyDays,
  type DirtyDay,
} from "./dirtyDays";
import { noPace, type Pace } from "./imports/importPacing";
import { takeTravTrackLock } from "./lock";

/** Dirty days one run projects at most. */
export const PROJECTION_DAYS_PER_RUN = 62;

const DAY_MS = 86_400_000;

/** `travtrack_derivation_state.last_error_kind` (CHECK). */
export type ProjectionErrorKind = "disabled" | "database" | "reducer";

export type CountryProjectionDeps = {
  /** `services/geo/countryFromCoordinates.ts` unless a test injects one. */
  countryAt?: (lat: number, lon: number) => string | null;
  /** Built from the account's flights unless injected. */
  atKnownAirport?: KnownAirportTest;
  /** Built from the account's flights unless injected. */
  inFlight?: InFlightTest;
  maxDays?: number;
  /** The derivation read's cap; its default unless a test needs a small one. */
  maxPoints?: number;
  /** Test seam: runs inside the day's transaction, after the replace, before the ack. */
  beforeAck?: (day: string) => Promise<void>;
  /** Pause after each day so a backlog cannot starve the web (`adaptivePacer`); none unless given. */
  pace?: Pace;
};

export type CountryProjectionResult = {
  /** `skipped`: the account's provider is not TravTrack; nothing was touched. */
  status: "done" | "disabled" | "skipped" | "failed";
  /** Days replaced and acknowledged. */
  projected: number;
  /** Days marked again while they were projected; they run again. */
  rerun: number;
  errorKind: ProjectionErrorKind | null;
};

/** A failure of the reduction itself, kept apart from the database's. */
class ReducerFailure extends Error {}

/** The read was cancelled: TravTrack or the provider was switched while it ran. */
class Cancelled extends Error {}

/** The generation moved under the lock — impossible while removals take it; never published. */
class StaleRead extends Error {}

async function recordState(userId: string, errorKind: ProjectionErrorKind | null): Promise<void> {
  await prisma.travTrackDerivationState.upsert({
    where: { userId },
    create: { userId, lastRunAt: new Date(), lastErrorKind: errorKind },
    update: { lastRunAt: new Date(), lastErrorKind: errorKind },
  });
}

/** A raised reducer version re-marks every day holding TravTrack points, once. */
async function remarkOnReducerChange(userId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await takeTravTrackLock(tx, userId);
    const state = await tx.travTrackDerivationState.findUnique({
      where: { userId },
      select: { countryReducerVersion: true },
    });
    if ((state?.countryReducerVersion ?? 0) >= COUNTRY_DAY_REDUCER_VERSION) return;
    await markAllPointDaysDirty(tx, userId);
    await tx.travTrackDerivationState.upsert({
      where: { userId },
      create: { userId, countryReducerVersion: COUNTRY_DAY_REDUCER_VERSION },
      update: { countryReducerVersion: COUNTRY_DAY_REDUCER_VERSION },
    });
  });
}

type Resolved = Required<Pick<CountryProjectionDeps, "countryAt" | "atKnownAirport" | "inFlight">>;

async function resolveDeps(userId: string, deps: CountryProjectionDeps): Promise<Resolved> {
  const countryAt = deps.countryAt ?? (await getCountryResolver()).countryAt;
  const [atKnownAirport, inFlight] = await Promise.all([
    deps.atKnownAirport ?? buildKnownAirportTest(userId),
    deps.inFlight ?? buildFlightAirTimeTest(userId, countryAt),
  ]);
  return { countryAt, atKnownAirport, inFlight };
}

/** One country-day bucket: a date under one cut, and the windows (all of them) that make it up. */
type Bucket = { date: string; dayRule: CountryDayRule; fromMs: number; untilMs: number };

const LEGACY_RULE = { utc: "legacy", local: "local" } as const;

/**
 * The buckets the UTC day `day` feeds (ADR 0004 §7). A row is a (date, cut) pair: before the
 * account's cutover the date is the UTC day, after it the travel-local day, and the seam holds
 * one row of each — every instant lies in exactly one window, so it feeds exactly one row.
 * `stale` are the (date, cut) pairs of the neighbourhood that no window forms any more (a
 * re-cut undone, a zone corrected): their rows go.
 */
async function bucketsOf(
  userId: string,
  day: string
): Promise<{
  buckets: Bucket[];
  stale: Array<{ date: string; dayRule: CountryDayRule }>;
  dayOf: DayOf;
}> {
  const startMs = Date.parse(`${day}T00:00:00.000Z`);
  const reads = await travelDaysOf(userId, shiftDate(day, -1), shiftDate(day, 1), {
    legacyCut: "utc",
  });
  const buckets: Bucket[] = [];
  const stale: Array<{ date: string; dayRule: CountryDayRule }> = [];
  const cells: Array<{ from: number; until: number; date: string; dayRule: CountryDayRule }> = [];
  for (const read of reads) {
    for (const dayRule of ["utc", "local"] as const) {
      const windows = read.windows
        .filter((w) => w.rule === LEGACY_RULE[dayRule])
        .map((w) => ({ from: Date.parse(w.fromAt), until: Date.parse(w.untilAt) }));
      for (const w of windows) cells.push({ ...w, date: read.date, dayRule });
      if (windows.length === 0) {
        stale.push({ date: read.date, dayRule });
      } else if (windows.some((w) => w.from < startMs + DAY_MS && w.until > startMs)) {
        buckets.push({
          date: read.date,
          dayRule,
          fromMs: Math.min(...windows.map((w) => w.from)),
          untilMs: Math.max(...windows.map((w) => w.until)),
        });
      }
    }
  }
  cells.sort((a, b) => a.from - b.from);
  const dayOf: DayOf = (ms) => {
    const cell = cells.find((c) => c.from <= ms && ms < c.until);
    return cell ? { date: cell.date, dayRule: cell.dayRule } : { date: utcDay(ms), dayRule: "utc" };
  };
  return { buckets, stale, dayOf };
}

/** One dirty UTC day: read, reduce, replace, ack — one transaction. True when acknowledged. */
async function projectDay(
  userId: string,
  dirty: DirtyDay,
  resolved: Resolved,
  deps: CountryProjectionDeps
): Promise<boolean> {
  const startAt = utcMidnight(dirty.day);
  return prisma.$transaction(
    async (tx) => {
      await takeTravTrackLock(tx, userId);
      // Acknowledged by another run meanwhile: nothing to do.
      const version = await tx.travTrackDirtyDay.findUnique({
        where: { userId_day: { userId, day: startAt } },
        select: { version: true, done: true },
      });
      if (!version || (version.done & COUNTRY_DAYS_BIT) !== 0) return true;
      const { buckets, stale, dayOf } = await bucketsOf(userId, dirty.day);
      const keep = new Set(buckets.map((b) => `${b.dayRule} ${b.date}`));
      let observations: CountryDayObservation[] = [];
      let truncated = false;
      if (buckets.length > 0) {
        // The buckets' windows and each device's context beyond either edge: the mask judges a
        // run across a window edge as a continuous read would. Only the buckets' rows are
        // written; a neighbouring date's partial reading is dropped below.
        const read = await readTravTrackDerivation(
          userId,
          await contextWindow(
            userId,
            new Date(Math.min(...buckets.map((b) => b.fromMs))),
            new Date(Math.max(...buckets.map((b) => b.untilMs))),
            tx
          ),
          {
            // Between pages: a switch takes effect within the day, not after it.
            isAllowed: async () => (await travTrackDerivationAllowed(userId)) === "ok",
            ...(deps.maxPoints === undefined ? {} : { maxPoints: deps.maxPoints }),
          }
        );
        // Rolls the day back whole: its rows and its dirty mark stay.
        if (read.cancelled) throw new Cancelled();
        if ((await historyGeneration(tx, userId)) !== read.generation) throw new StaleRead();
        const accumulator = createCountryDayAccumulator();
        try {
          accumulateCountryDays(
            accumulator,
            read.points.filter((p) => !p.inFlight).map(toTimedPosition),
            resolved.countryAt,
            resolved.atKnownAirport,
            resolved.inFlight,
            dayOf
          );
        } catch {
          throw new ReducerFailure();
        }
        observations = drainCountryDays(accumulator).filter((o) =>
          keep.has(`${o.dayRule ?? "utc"} ${o.date}`)
        );
        truncated = read.coverage === "truncated";
      }
      for (const b of buckets) {
        const from = utcMidnight(b.date);
        await replaceCountryDays(
          userId,
          "travtrack",
          { startAt: from, endAtExclusive: new Date(from.getTime() + DAY_MS), dayRule: b.dayRule },
          observations,
          truncated ? new Set([b.date]) : new Set<string>(),
          tx
        );
      }
      for (const s of stale) {
        const from = utcMidnight(s.date);
        await replaceCountryDays(
          userId,
          "travtrack",
          { startAt: from, endAtExclusive: new Date(from.getTime() + DAY_MS), dayRule: s.dayRule },
          [],
          new Set<string>(),
          tx
        );
      }
      await deps.beforeAck?.(dirty.day);
      return ackDirtyDay(
        tx,
        userId,
        { day: dirty.day, version: version.version },
        COUNTRY_DAYS_BIT
      );
    },
    { timeout: 120_000 }
  );
}

export async function projectTravTrackCountryDays(
  userId: string,
  deps: CountryProjectionDeps = {}
): Promise<CountryProjectionResult> {
  const result: CountryProjectionResult = {
    status: "done",
    projected: 0,
    rerun: 0,
    errorKind: null,
  };
  // Not allowed: TravTrack off is recorded; an account that switched away
  // keeps its rows and dirty days exactly as they are.
  const stop = async (allowance: DerivationAllowance): Promise<CountryProjectionResult> => {
    if (allowance === "disabled") {
      await recordState(userId, "disabled");
      return { ...result, status: "disabled", errorKind: "disabled" };
    }
    return { ...result, status: allowance === "providerOff" ? "skipped" : "done" };
  };
  const allowance = await travTrackDerivationAllowed(userId);
  if (allowance !== "ok") return stop(allowance);
  try {
    await remarkOnReducerChange(userId);
    const days = await pendingDirtyDays(
      userId,
      COUNTRY_DAYS_BIT,
      deps.maxDays ?? PROJECTION_DAYS_PER_RUN
    );
    if (days.length > 0) {
      const resolved = await resolveDeps(userId, deps);
      for (const day of days) {
        // Asked before every day: a switch stops the run, not the next one.
        const now = await travTrackDerivationAllowed(userId);
        if (now !== "ok") return stop(now);
        try {
          const pace = deps.pace ?? noPace;
          if (await pace(() => projectDay(userId, day, resolved, deps))) result.projected += 1;
          else result.rerun += 1;
        } catch (error) {
          if (!(error instanceof Cancelled)) throw error;
          return stop(await travTrackDerivationAllowed(userId));
        }
      }
    }
  } catch (error) {
    const errorKind: ProjectionErrorKind = error instanceof ReducerFailure ? "reducer" : "database";
    // Ids and kinds only: the day's positions never reach a log.
    logger.warn({
      operation: "travtrack.countryProjection.failed",
      userId,
      errorKind,
      stale: error instanceof StaleRead,
    });
    await recordState(userId, errorKind);
    return { ...result, status: "failed", errorKind };
  }
  await recordState(userId, null);
  return result;
}
