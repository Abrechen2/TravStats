import { prisma } from "../../../db";
import { ingestTravTrackPoints } from "../../travtrack/ingest";
import { SOURCES_BIT } from "../../travtrack/dirtyDays";
import { makeUser, pt, wipeTravTrack } from "../../travtrack/__tests__/fixtures";
import { travTrackSwitches } from "../../travtrack/__tests__/switches";
import { setLocationProvider } from "../../locationProvider/provider";
import { TIME_AT_PLACES_RULE_VERSION } from "../../../shared/timeAtPlaces";
import {
  queueStartupBackfill,
  resetStartupForTests,
  runTimeAtPlacesBackfill,
  scheduleTimeAtPlacesRun,
  setTimeAtPlacesRebuilder,
} from "../backgroundRuns";
import { rebuildTimeAtPlaces } from "../rebuild";
import { invalidateTimeAtPlaces } from "../invalidate";

/**
 * Time at places upfront (owner, 2026-11-29): the figures are built after deploy and after each
 * upload, never behind a "Jetzt berechnen" button.
 */
const PREFIX = "time-at-places-bg-";

describe("time at places is built before anyone looks", () => {
  const switches = travTrackSwitches();
  const runner = jest.fn(async (_userId: string, _opts?: { maxDays?: number }) => ({ days: 0 }));
  let userId: string;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY ??= "c".repeat(64);
    userId = await makeUser(`${PREFIX}a`);
    await prisma.userSettings.create({
      data: { userId, data: {}, enabledDomains: ["poi"], locationProvider: "travtrack" },
    });
  });
  afterAll(async () => {
    setTimeAtPlacesRebuilder(null);
    await switches.restore();
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
  });
  beforeEach(async () => {
    await switches.set({ beta: true, config: true });
    await setLocationProvider(userId, "travtrack");
    await wipeTravTrack([userId]);
    await prisma.timeAtPlaceState.deleteMany({ where: { userId } });
    await prisma.travTrackDirtyDay.deleteMany({ where: { userId } });
    runner.mockClear();
    runner.mockResolvedValue({ days: 0 });
    setTimeAtPlacesRebuilder(runner);
    resetStartupForTests();
  });

  const upload = (id: string) =>
    ingestTravTrackPoints({
      userId,
      deviceId: "dev-1",
      uploadId: id,
      points: [pt(id, "2026-11-26T13:30:00Z", 47.2573, 11.3233)],
    });

  it("a point upload queues an incremental rebuild without anyone pressing a button", async () => {
    setTimeAtPlacesRebuilder(runner, 20);
    await upload("up-1");
    expect(runner).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 120));
    expect(runner).toHaveBeenCalledWith(userId, expect.anything());
  });

  it("a changed input (fixed place, home circle) queues the rebuild too", async () => {
    setTimeAtPlacesRebuilder(runner, 20);
    await invalidateTimeAtPlaces(userId);
    await new Promise((r) => setTimeout(r, 120));
    expect(runner).toHaveBeenCalledWith(userId, expect.anything());
  });

  it("triggers inside the window share one run and a run drains what is still owed", async () => {
    await upload("up-5");
    await prisma.travTrackDirtyDay.updateMany({ where: { userId }, data: { done: SOURCES_BIT } });
    setTimeAtPlacesRebuilder(runner, 20);
    runner.mockResolvedValueOnce({ days: 120 }).mockResolvedValueOnce({ days: 1 });
    scheduleTimeAtPlacesRun(userId);
    scheduleTimeAtPlacesRun(userId);
    await new Promise((r) => setTimeout(r, 150));
    // One run of two passes (120 days built, one still owed), not two runs.
    expect(runner).toHaveBeenCalledTimes(2);
  });

  it("a failed run is retried instead of waiting for tonight", async () => {
    setTimeAtPlacesRebuilder(runner, 10);
    runner.mockRejectedValueOnce(new Error("db down"));
    scheduleTimeAtPlacesRun(userId);
    await new Promise((r) => setTimeout(r, 200));
    expect(runner).toHaveBeenCalledTimes(2);
  });

  it("days that stay pending do not hold the slot for a hundred passes", async () => {
    await upload("up-4");
    await prisma.travTrackDirtyDay.updateMany({ where: { userId }, data: { done: SOURCES_BIT } });
    setTimeAtPlacesRebuilder(runner, 10);
    runner.mockResolvedValue({ days: 120 });
    scheduleTimeAtPlacesRun(userId);
    await new Promise((r) => setTimeout(r, 300));
    // One day owed: the first pass plus the one the count allows, not MAX_PASSES.
    expect(runner.mock.calls.length).toBeLessThanOrEqual(3);
  });

  it("startup enqueues the backfill once per process and rebuilds an account on a rule bump", async () => {
    await upload("up-2");
    await prisma.travTrackDirtyDay.updateMany({ where: { userId }, data: { done: SOURCES_BIT } });
    await prisma.timeAtPlaceState.create({
      data: { userId, ruleVersion: TIME_AT_PLACES_RULE_VERSION - 1, fingerprint: "old" },
    });
    const seen: boolean[] = [];
    setTimeAtPlacesRebuilder(async (u, opts) => {
      const r = await rebuildTimeAtPlaces(u, opts);
      if (u === userId) seen.push(r.reset);
      return r;
    });
    const result = await runTimeAtPlacesBackfill();
    expect(result.failed).toBe(0);
    expect(seen[0]).toBe(true);
    const state = await prisma.timeAtPlaceState.findUnique({ where: { userId } });
    expect(state?.ruleVersion).toBe(TIME_AT_PLACES_RULE_VERSION);
    // At the current rule version, with nothing pending, a second backfill resets nothing.
    seen.length = 0;
    await runTimeAtPlacesBackfill();
    expect(seen.every((reset) => !reset)).toBe(true);
  });

  it("queueStartupBackfill runs the backfill once however often the scheduler starts", async () => {
    setTimeAtPlacesRebuilder(runner);
    await upload("up-3");
    queueStartupBackfill(10);
    queueStartupBackfill(10);
    await new Promise((r) => setTimeout(r, 200));
    const calls = runner.mock.calls.filter(([u]) => u === userId).length;
    expect(calls).toBe(1);
  });
});
