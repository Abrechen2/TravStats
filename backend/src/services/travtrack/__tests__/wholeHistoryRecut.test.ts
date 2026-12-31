import { prisma } from "../../../db";
import { COUNTRY_DAY_REDUCER_VERSION } from "../../dawarich/countryDaySweep";
import { setLocationProvider } from "../../locationProvider/provider";
import { projectTravTrackCountryDays } from "../countryProjection";
import {
  ALL_PROJECTION_BITS,
  EXPLORED_BIT,
  markTravTrackDaysDirty,
  TRAVEL_DAY_BITS,
  VISITS_BIT,
} from "../dirtyDays";
import {
  advanceWholeHistoryRecut,
  changedDates,
  runWholeHistoryRecut,
  STALL_MS,
} from "../travelDay/wholeHistory";
import { makeUser, storePoint, wipeTravTrack } from "./fixtures";
import { travTrackSwitches } from "./switches";

/**
 * ADR 0004, owner 2026-12-06: the whole history is re-cut to travel-local days once, through
 * the dirty-day machinery. A fix at 02:00Z on 30 Nov in Puerto Rico is 29 Nov 22:00 there: the
 * pre-0004 cut put it on 30 Nov, the travel-local cut on 29 Nov.
 */

const PREFIX = "travtrack-wholehistory-";
const PR = "America/Puerto_Rico";
const at = (iso: string) => Date.parse(iso);
const countryAt = () => "PR";
const EPOCH = new Date(0);

describe("the whole-history re-cut", () => {
  const switches = travTrackSwitches();
  let userId: string;

  const dates = async () =>
    (
      await prisma.countryDay.findMany({
        where: { userId, source: "travtrack" },
        orderBy: { date: "asc" },
        select: { date: true },
      })
    ).map((r) => r.date.toISOString().slice(0, 10));

  /** The account as 2.9.0-rc.1 left it: a legacy cut up to a cutover, then the migration's state. */
  const legacyThenMigrate = async () => {
    await prisma.dayRuleSpan.create({
      data: { userId, kind: "cutover", fromAt: new Date("2027-01-01T00:00:00Z") },
    });
    await prisma.$transaction((tx) => markTravTrackDaysDirty(tx, userId, ["2026-11-30"]));
    await projectTravTrackCountryDays(userId, { countryAt });
    await prisma.dayRuleSpan.updateMany({
      where: { userId, kind: "cutover" },
      data: { fromAt: EPOCH },
    });
    await prisma.travelDayRecut.create({ data: { userId } });
  };

  /** What the 15-minute projections do for the rest: acknowledge every bit, rebuild the inferred days. */
  const drained = async () => {
    await prisma.travTrackDirtyDay.updateMany({
      where: { userId },
      data: { done: ALL_PROJECTION_BITS },
    });
    await prisma.travTrackDerivationState.update({
      where: { userId },
      data: { inferredRebuildDue: false },
    });
  };

  beforeAll(async () => {
    userId = await makeUser(`${PREFIX}a`);
  });

  afterAll(async () => {
    await wipeTravTrack([userId]);
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  beforeEach(async () => {
    await switches.set({ beta: true, config: true });
    await setLocationProvider(userId, "travtrack");
    await wipeTravTrack([userId]);
    await prisma.countryDay.deleteMany({ where: { userId } });
    await prisma.travTrackDirtyDay.deleteMany({ where: { userId } });
    await prisma.dayRuleSpan.deleteMany({ where: { userId } });
    await prisma.travelDayRecut.deleteMany({ where: { userId } });
    await prisma.travTrackDerivationState.upsert({
      where: { userId },
      create: { userId, countryReducerVersion: COUNTRY_DAY_REDUCER_VERSION },
      update: { countryReducerVersion: COUNTRY_DAY_REDUCER_VERSION, inferredRebuildDue: false },
    });
    await storePoint(userId, { t: at("2026-11-30T02:00:00Z"), lat: 18.4, lon: -66.1, zone: PR });
  });

  it("counts a date once, however many sources moved it", () => {
    expect(changedDates(["2026-11-30|PR"], ["2026-11-29|PR"])).toBe(2);
    expect(changedDates(["2026-11-30|PR", "2026-11-30|US"], ["2026-11-30|PR"])).toBe(1);
    expect(changedDates(["2026-11-30|PR"], ["2026-11-30|PR"])).toBe(0);
  });

  it("re-derives a pre-upgrade UTC day as the travel-local day and records the two dates that moved", async () => {
    await legacyThenMigrate();
    expect(await dates()).toEqual(["2026-11-30"]);

    expect(await advanceWholeHistoryRecut(userId)).toBe("marked");
    // Marked, not yet re-derived: the job never writes a country day itself.
    expect(await dates()).toEqual(["2026-11-30"]);
    expect(await advanceWholeHistoryRecut(userId)).toBe("waiting");

    await projectTravTrackCountryDays(userId, { countryAt });
    await drained();
    expect(await advanceWholeHistoryRecut(userId)).toBe("done");

    expect(await dates()).toEqual(["2026-11-29"]);
    const row = await prisma.travelDayRecut.findUniqueOrThrow({ where: { userId } });
    expect(row.status).toBe("done");
    // 30 Nov lost its row and 29 Nov gained one: two dates differ.
    expect(row.daysChanged).toBe(2);
    expect(row.before).toBeNull();
  });

  it("counts the days it marked and how many are still owed, so the page can show progress", async () => {
    await legacyThenMigrate();
    await advanceWholeHistoryRecut(userId);
    let row = await prisma.travelDayRecut.findUniqueOrThrow({ where: { userId } });
    expect(row.daysTotal).toBeGreaterThan(0);
    expect(row.daysDone).toBe(0);

    await advanceWholeHistoryRecut(userId);
    row = await prisma.travelDayRecut.findUniqueOrThrow({ where: { userId } });
    expect(row.daysDone).toBe(0);

    await projectTravTrackCountryDays(userId, { countryAt });
    await drained();
    await advanceWholeHistoryRecut(userId);
    row = await prisma.travelDayRecut.findUniqueOrThrow({ where: { userId } });
    expect(row.status).toBe("done");
    expect(row.daysDone).toBe(row.daysTotal);
  });

  it("leaves Dawarich-sourced days on UTC and does not count them", async () => {
    await legacyThenMigrate();
    await prisma.countryDay.create({
      data: {
        userId,
        date: new Date("2026-11-30T00:00:00Z"),
        countryCode: "PR",
        source: "dawarich",
        pointCount: 5,
        spanKm: 0,
        dayRule: "utc",
      },
    });
    await advanceWholeHistoryRecut(userId);
    await projectTravTrackCountryDays(userId, { countryAt });
    await drained();
    await advanceWholeHistoryRecut(userId);
    const kept = await prisma.countryDay.findMany({ where: { userId, source: "dawarich" } });
    expect(kept.map((r) => [r.date.toISOString().slice(0, 10), r.dayRule])).toEqual([
      ["2026-11-30", "utc"],
    ]);
    expect((await prisma.travelDayRecut.findUniqueOrThrow({ where: { userId } })).daysChanged).toBe(
      2
    );
  });

  it("is idempotent: a finished account is left alone and a second run changes nothing", async () => {
    await legacyThenMigrate();
    await advanceWholeHistoryRecut(userId);
    await projectTravTrackCountryDays(userId, { countryAt });
    await drained();
    await advanceWholeHistoryRecut(userId);
    const first = await prisma.travelDayRecut.findUniqueOrThrow({ where: { userId } });
    expect(await advanceWholeHistoryRecut(userId)).toBe("none");
    const second = await prisma.travelDayRecut.findUniqueOrThrow({ where: { userId } });
    expect(second.finishedAt).toEqual(first.finishedAt);
    expect(second.daysChanged).toBe(first.daysChanged);
  });

  it("waits while TravTrack is off, then marks", async () => {
    await legacyThenMigrate();
    await switches.set({ beta: true, config: false });
    expect(await advanceWholeHistoryRecut(userId)).toBe("waiting");
    expect((await prisma.travelDayRecut.findUniqueOrThrow({ where: { userId } })).status).toBe(
      "pending"
    );
    await switches.set({ beta: true, config: true });
    expect(await advanceWholeHistoryRecut(userId)).toBe("marked");
  });

  it("keeps an account that switched away from TravTrack pending, and marks it when it returns", async () => {
    await legacyThenMigrate();
    await setLocationProvider(userId, "none");
    expect(await advanceWholeHistoryRecut(userId)).toBe("waiting");
    expect(await dates()).toEqual(["2026-11-30"]);
    expect((await prisma.travelDayRecut.findUniqueOrThrow({ where: { userId } })).status).toBe(
      "pending"
    );
    await setLocationProvider(userId, "travtrack");
    expect(await advanceWholeHistoryRecut(userId)).toBe("marked");
  });

  it("reopens and waits for only the projections that read the cut, not the visits or the map", async () => {
    await legacyThenMigrate();
    // Before the upgrade every projection had acknowledged the day.
    await prisma.travTrackDirtyDay.updateMany({
      where: { userId },
      data: { done: ALL_PROJECTION_BITS },
    });

    expect(await advanceWholeHistoryRecut(userId)).toBe("marked");
    const marked = await prisma.travTrackDirtyDay.findFirstOrThrow({ where: { userId } });
    // The visits (five days a run, newest first) and the explored cells keep their bits:
    // with them reopened ten years of history took about eight days to close.
    expect(marked.done).toBe(VISITS_BIT | EXPLORED_BIT);

    await projectTravTrackCountryDays(userId, { countryAt });
    await prisma.travTrackDirtyDay.updateMany({
      where: { userId },
      data: { done: TRAVEL_DAY_BITS },
    });
    await prisma.travTrackDerivationState.update({
      where: { userId },
      data: { inferredRebuildDue: false },
    });
    expect(await advanceWholeHistoryRecut(userId)).toBe("done");
  });

  it("never closes a stalled re-cut with a guess: the baseline stays until the days are re-derived", async () => {
    await legacyThenMigrate();
    await advanceWholeHistoryRecut(userId);
    const later = new Date(Date.now() + STALL_MS + 60_000);
    expect(await advanceWholeHistoryRecut(userId, later)).toBe("waiting");
    const row = await prisma.travelDayRecut.findUniqueOrThrow({ where: { userId } });
    expect(row.status).toBe("marked");
    expect(row.before).not.toBeNull();
    const run = await runWholeHistoryRecut(later);
    expect(run.stillOpen).toBeGreaterThanOrEqual(1);
  });
});
