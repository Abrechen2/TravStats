import { prisma } from "../../../../db";
import { makeUser, wipeTravTrack } from "../../__tests__/fixtures";
import { questionableDayCount, questionableDays, summaryOf } from "../choices";

const PREFIX = "travtrack-qdays-";

type Score = { source: string; score: number };

describe("TravTrack — which days need a decision", () => {
  let userId: string;
  let n = 0;

  async function day(opts: {
    scores: Score[];
    outlierCount?: number;
    outlierDecision?: string | null;
  }) {
    n += 1;
    const d = new Date(Date.UTC(2020, 0, n));
    await prisma.travTrackDaySource.create({
      data: {
        userId,
        day: d,
        zone: "UTC",
        fromAt: d,
        untilAt: new Date(d.getTime() + 86_400_000),
        segments: [],
        scores: opts.scores.map((s) => ({
          ...s,
          signals: { points: 10, accuracyKnownShare: 1, usable: 10 },
        })),
        outlierIds: [],
        outlierCount: opts.outlierCount ?? 0,
        outlierDecision: opts.outlierDecision ?? null,
        breaks: [],
        bridges: [],
        mixed: opts.scores.length > 1,
        bestScore: opts.scores[0].score,
        derivedAt: new Date(),
      },
    });
    return d.toISOString().slice(0, 10);
  }

  beforeAll(async () => {
    userId = await makeUser(`${PREFIX}a`);
  });
  beforeEach(async () => {
    await wipeTravTrack([userId]);
    await prisma.travTrackDaySource.deleteMany({ where: { userId } });
    n = 0;
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
    await prisma.$disconnect();
  });

  it("a single low-score import day is not counted as questionable, only marked inaccurate", async () => {
    await day({ scores: [{ source: "gpx:timeline", score: 0.2 }] });
    expect(await questionableDayCount(userId)).toBe(0);
    expect((await questionableDays(userId)).days).toEqual([]);
    const row = await prisma.travTrackDaySource.findFirst({ where: { userId } });
    expect(summaryOf(row)).toMatchObject({ questionable: false, inaccurate: true });
  });

  it("a mixed day whose best source is clearly ahead is not counted", async () => {
    await day({
      scores: [
        { source: "companion:p", score: 0.9 },
        { source: "gpx:t", score: 0.4 },
      ],
    });
    expect(await questionableDayCount(userId)).toBe(0);
    const row = await prisma.travTrackDaySource.findFirst({ where: { userId } });
    expect(summaryOf(row)).toMatchObject({ questionable: false, inaccurate: false });
  });

  it("a mixed day without a clear winner is counted", async () => {
    const close = await day({
      scores: [
        { source: "companion:p", score: 0.8 },
        { source: "dawarich:x", score: 0.75 },
      ],
    });
    const poor = await day({
      scores: [
        { source: "companion:p", score: 0.4 },
        { source: "gpx:t", score: 0.1 },
      ],
    });
    expect(await questionableDayCount(userId)).toBe(2);
    const { days } = await questionableDays(userId);
    expect(days.map((d) => d.date).sort()).toEqual([close, poor].sort());
    expect(days.find((d) => d.date === poor)?.reasons).toEqual(["lowScore", "mixed"]);
    expect(days.find((d) => d.date === close)?.reasons).toEqual(["mixed"]);
  });

  it("a gap of exactly 0.15 is a clear lead whatever the float subtraction says", async () => {
    await day({
      scores: [
        { source: "companion:p", score: 0.8 },
        { source: "gpx:t", score: 0.65 },
      ],
    });
    await day({
      scores: [
        { source: "companion:p", score: 0.7 },
        { source: "gpx:t", score: 0.55 },
      ],
    });
    expect(await questionableDayCount(userId)).toBe(0);
  });

  it("open outliers are counted, a decided one is not", async () => {
    await day({ scores: [{ source: "companion:p", score: 0.9 }], outlierCount: 3 });
    await day({
      scores: [{ source: "companion:p", score: 0.9 }],
      outlierCount: 3,
      outlierDecision: "discard",
    });
    expect(await questionableDayCount(userId)).toBe(1);
    expect((await questionableDays(userId)).days[0].reasons).toEqual(["outliers"]);
  });
});
