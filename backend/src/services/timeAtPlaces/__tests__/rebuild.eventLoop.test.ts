import { monitorEventLoopDelay } from "perf_hooks";
import { prisma } from "../../../db";
import { makeUser, wipeTravTrack } from "../../travtrack/__tests__/fixtures";
import { setSlicePauseForTests } from "../../jobs/yieldToRequests";
import { drainAccount } from "../backgroundRuns";
import { countPendingDays, DAYS_PER_RUN, rebuildTimeAtPlaces } from "../rebuild";
import { freshnessOf } from "../stats";

/**
 * RC incident 2026-11-29: after rc.54 the upfront time-at-places backfill of one account with
 * 4437 pending days kept Node at 100 % CPU for 21 minutes; requests took 12–62 s. A synthetic
 * 4000-day backlog — hourly fixes, plus two weeks of 10-second fixes as the Companion records
 * them — must rebuild completely while the event loop stays responsive.
 */

const DAYS = 4000;
const START = "2015-01-01";
const DENSE_FROM = "2020-06-01";
const DENSE_DAYS = 14;

describe("time-at-places backfill keeps the event loop responsive", () => {
  let userId: string;

  beforeAll(async () => {
    userId = await makeUser("time-at-places-eventloop");
    await wipeTravTrack([userId]);
    await prisma.travTrackDirtyDay.deleteMany({ where: { userId } });
    await prisma.userSettings.deleteMany({ where: { userId } });
    await prisma.userSettings.create({
      data: { userId, data: { display: { timezone: "Europe/Berlin" } } },
    });
    // Home at night, office by day, ~10 m jitter: one hourly fix over the whole span…
    const pointsSql = (from: string, days: number, step: string) => `
      INSERT INTO travtrack_points (id, user_id, t, t_s, lat, lon, accuracy_m, origin, origin_ref, device_id)
      SELECT gen_random_uuid(), $1, ts, extract(epoch from ts)::int,
             CASE WHEN extract(hour from ts) BETWEEN 8 AND 16 THEN 52.545 ELSE 52.5 END
               + (random() - 0.5) * 0.0002,
             13.3 + (random() - 0.5) * 0.0002, 10, 'companion:p', 'el-' || extract(epoch from ts)::bigint, 'p'
        FROM generate_series(timestamptz '${from}', timestamptz '${from}' + interval '${days} days'
                             - interval '1 second', interval '${step}') ts
      ON CONFLICT DO NOTHING`;
    await prisma.$executeRawUnsafe(pointsSql(START, DAYS, "1 hour"), userId);
    // …and two weeks of 10-second fixes (~121k points), the read that used to block for seconds.
    await prisma.$executeRawUnsafe(pointsSql(DENSE_FROM, DENSE_DAYS, "10 seconds"), userId);
    await prisma.$executeRawUnsafe(
      `INSERT INTO travtrack_dirty_days (user_id, day, version, done)
       SELECT $1, d::date, 1, 16
         FROM generate_series(date '${START}', date '${START}' + ${DAYS - 1}, interval '1 day') d`,
      userId
    );
    await prisma.$executeRawUnsafe("ANALYZE travtrack_points");
    setSlicePauseForTests(5);
  }, 120_000);

  afterAll(async () => {
    setSlicePauseForTests(null);
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("rebuilds 4000 days with p99 event-loop lag under 200 ms and correct progress", async () => {
    expect(await countPendingDays(userId)).toBe(DAYS);

    const lag = monitorEventLoopDelay({ resolution: 10 });
    lag.enable();
    // Progress after one pass is exactly what the pass took.
    const first = await rebuildTimeAtPlaces(userId, { maxDays: DAYS_PER_RUN });
    expect(first.days).toBe(DAYS_PER_RUN);
    expect((await freshnessOf(userId)).pendingDays).toBe(DAYS - DAYS_PER_RUN);

    const rest = await drainAccount(userId);
    lag.disable();

    const p99Ms = lag.percentile(99) / 1e6;
    const maxMs = lag.max / 1e6;
    expect(p99Ms).toBeLessThan(200);
    // No single stall of a second (the dense weeks held the loop ~1.5 s per read before).
    expect(maxMs).toBeLessThan(1_000);

    expect(rest).toBe(DAYS - DAYS_PER_RUN);
    const fresh = await freshnessOf(userId);
    expect(fresh).toMatchObject({ pendingDays: 0, totalDays: DAYS, truncated: false });
    // The dense weeks are the measured days (hourly fixes leave gaps longer than a session joins).
    expect(await prisma.timeAtPlaceDay.count({ where: { userId } })).toBeGreaterThanOrEqual(
      DENSE_DAYS
    );
  }, 600_000);
});
