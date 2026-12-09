import { prisma } from "../../../db";
import { travTrackDay } from "../dayView";
import { makeUser, storePoint, wipeTravTrack } from "./fixtures";

/**
 * Two stays 40 km apart and not one fix between them (the phone had not delivered the drive):
 * the day names a possible drive between them instead of showing nothing.
 */

const PREFIX = "travtrack-possible-drive-";
const MIN = 60_000;
const at = (iso: string) => Date.parse(iso);

describe("TravTrack day — a silence between two far-apart stays", () => {
  let userId: string;
  const stay = async (from: string, lat: number) => {
    for (let k = 0; k <= 6; k++) {
      await storePoint(userId, {
        t: at(from) + k * 5 * MIN,
        lat: lat + (k % 2) * 0.0002,
        lon: 12.1,
      });
    }
  };

  beforeAll(async () => {
    userId = await makeUser(`${PREFIX}a`);
    await prisma.userSettings.create({
      data: { userId, data: { display: { timezone: "Europe/Berlin" } }, enabledDomains: [] },
    });
  });
  beforeEach(async () => {
    await wipeTravTrack([userId]);
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
    await prisma.$disconnect();
  });

  it("shows a possible drive, with no route and the straight line, between the two stops", async () => {
    await stay("2026-12-09T05:00:00Z", 47.8);
    await stay("2026-12-09T09:00:00Z", 48.16);
    const day = await travTrackDay(userId, "2026-12-09");
    expect(day.stops).toHaveLength(2);
    expect(day.legs).toHaveLength(1);
    expect(day.legs[0]).toMatchObject({
      possible: true,
      mode: "unknown",
      ranges: [],
      fromMs: day.stops[0].untilMs,
      untilMs: day.stops[1].fromMs,
    });
    expect(day.legs[0].distanceM).toBeGreaterThan(39_000);
  });

  it("shows nothing between two stays of one place", async () => {
    await stay("2026-12-09T05:00:00Z", 47.8);
    await stay("2026-12-09T09:00:00Z", 47.8);
    expect((await travTrackDay(userId, "2026-12-09")).legs).toEqual([]);
  });
});
