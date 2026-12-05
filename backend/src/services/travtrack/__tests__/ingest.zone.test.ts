import { prisma } from "../../../db";
import logger from "../../../utils/logger";
import { ingestTravTrackPoints } from "../ingest";
import { makeUser, pt, wipeTravTrack } from "./fixtures";

/**
 * ADR 0004: a fix carries the IANA zone its phone showed at that instant. It is
 * a fact that cannot be re-derived, so a bad name must never cost the point and
 * never vanish silently.
 */

const PREFIX = "travtrack-ingest-zone-";

describe("TravTrack ingest — the zone of a fix", () => {
  let userId: string;
  const ingest = (uploadId: string, points: Record<string, unknown>[]) =>
    ingestTravTrackPoints({ userId, deviceId: "phone-1", uploadId, points });
  const zoneOf = async (ref: string) =>
    (await prisma.travTrackPoint.findFirstOrThrow({ where: { userId, originRef: ref } })).zone;

  beforeAll(async () => {
    userId = await makeUser(`${PREFIX}a`);
  });
  beforeEach(async () => {
    await wipeTravTrack([userId]);
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
    await prisma.$disconnect();
  });

  it("stores the zone a point carries and null for a point without one", async () => {
    const { result } = await ingest("z1", [
      pt("a", "2026-11-30T23:22:00Z", 18.4, -66.1, { zone: "America/Puerto_Rico" }),
      pt("b", "2026-11-30T23:23:00Z", 18.4, -66.2),
    ]);
    expect(result.stored).toBe(2);
    expect(await zoneOf("a")).toBe("America/Puerto_Rico");
    expect(await zoneOf("b")).toBeNull();
    expect(result.outcomes.some((o) => "zoneDropped" in o)).toBe(false);
  });

  it("stores a point with an unknown zone name as null, keeps the point, says so and logs it with the tzdata version", async () => {
    const warn = jest.spyOn(logger, "warn").mockImplementation(() => logger);
    const { result } = await ingest("z2", [
      pt("m", "2026-11-30T23:22:00Z", 18.4, -66.1, { zone: "Mars/Olympus" }),
      pt("n", "2026-11-30T23:23:00Z", 18.4, -66.2, { zone: 42 }),
    ]);
    expect(result.stored).toBe(2);
    expect(result.dropped).toBe(0);
    expect(result.outcomes).toEqual([
      { index: 0, id: "m", outcome: "stored", zoneDropped: true },
      { index: 1, id: "n", outcome: "stored", zoneDropped: true },
    ]);
    expect(await zoneOf("m")).toBeNull();
    expect(await zoneOf("n")).toBeNull();
    const call = warn.mock.calls
      .map((c) => c[0] as unknown as Record<string, unknown>)
      .find((o) => o.operation === "travtrack.points.zoneDropped");
    expect(call).toMatchObject({ count: 2, names: ["Mars/Olympus", "number"] });
    expect(call?.tzdata).toBe(process.versions.tz);
  });

  it("does not take a raw offset for a zone", async () => {
    const { result } = await ingest("z3", [
      pt("o", "2026-11-30T23:22:00Z", 18.4, -66.1, { zone: "-04:00" }),
    ]);
    expect(result.outcomes[0]).toMatchObject({ outcome: "stored", zoneDropped: true });
    expect(await zoneOf("o")).toBeNull();
  });
});
