import { prisma } from "../../../../db";
import { ingestTravTrackPoints } from "../../ingest";
import { markTravTrackDaysDirty } from "../../dirtyDays";
import { makeUser, pt, wipeTravTrack } from "../../__tests__/fixtures";
import { travTrackSwitches } from "../../__tests__/switches";
import { setLocationProvider } from "../../../locationProvider/provider";
import {
  NIGHTLY_VISIT_DAYS,
  runNightlyVisits,
  scheduleVisitRunAfterUpload,
  setVisitRunner,
  VISIT_UPLOAD_DELAY_MS,
} from "../backgroundRuns";

/**
 * Stops in the background (owner, 2026-11-29): the Völs stop was never asked about while the
 * day stayed closed. An upload now queues the account's visit run; a night catches up the rest.
 */
const PREFIX = "travtrack-visit-bg-";

describe("visit suggestions run in the background", () => {
  const switches = travTrackSwitches();
  const runner = jest.fn(async (_userId: string, _maxDays: number) => {});
  let userId: string;

  beforeAll(async () => {
    process.env.ENCRYPTION_KEY ??= "c".repeat(64);
    userId = await makeUser(`${PREFIX}a`);
    await prisma.userSettings.create({
      data: { userId, data: {}, enabledDomains: ["poi"], locationProvider: "travtrack" },
    });
  });
  afterAll(async () => {
    setVisitRunner(null);
    await switches.restore();
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
  });
  beforeEach(async () => {
    await switches.set({ beta: true, config: true });
    await setLocationProvider(userId, "travtrack");
    await wipeTravTrack([userId]);
    await prisma.travTrackDirtyDay.deleteMany({ where: { userId } });
    runner.mockClear();
    setVisitRunner(runner);
  });
  afterEach(() => jest.useRealTimers());

  it("a Companion upload that stored points queues one visit run, without the day being opened", async () => {
    setVisitRunner(runner, 20);
    const upload = (id: string) =>
      ingestTravTrackPoints({
        userId,
        deviceId: "dev-1",
        uploadId: id,
        points: [pt(id, "2026-11-26T13:30:00Z", 47.2573, 11.3233)],
      });
    await upload("up-1");
    expect(runner).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 80));
    expect(runner).toHaveBeenCalledTimes(1);
    expect(runner.mock.calls[0][0]).toBe(userId);
  });

  it("uploads inside the window share one run; one during a run earns exactly one more", async () => {
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask"] });
    let release: () => void = () => {};
    runner.mockImplementationOnce(() => new Promise<void>((r) => (release = r)));
    scheduleVisitRunAfterUpload(userId);
    scheduleVisitRunAfterUpload(userId);
    jest.advanceTimersByTime(VISIT_UPLOAD_DELAY_MS);
    await Promise.resolve();
    expect(runner).toHaveBeenCalledTimes(1);
    scheduleVisitRunAfterUpload(userId);
    scheduleVisitRunAfterUpload(userId);
    release();
    await new Promise((r) => setImmediate(r));
    jest.advanceTimersByTime(VISIT_UPLOAD_DELAY_MS);
    await Promise.resolve();
    expect(runner).toHaveBeenCalledTimes(2);
  });

  it("the nightly catch-up reads every TravTrack account with an owed visit day over the horizon", async () => {
    await prisma.$transaction((tx) => markTravTrackDaysDirty(tx, userId, ["2026-11-26"]));
    const out = await runNightlyVisits();
    expect(out.accounts).toBeGreaterThanOrEqual(1);
    expect(runner).toHaveBeenCalledWith(userId, NIGHTLY_VISIT_DAYS);
  });

  it("skips an account with no owed visit day", async () => {
    await runNightlyVisits();
    expect(runner.mock.calls.some(([id]) => id === userId)).toBe(false);
  });
});
