import { describe, it, expect, jest, beforeAll, beforeEach, afterAll } from "@jest/globals";

const searchAssetsByDate = jest.fn<(range: unknown) => Promise<unknown>>();
jest.mock("../../services/immich/immichClient", () => ({
  createImmichClient: () => ({ searchAssetsByDate }),
}));
jest.mock("../../services/immich/immichResolver", () => ({
  getImmichConnection: async () => ({ baseUrl: "http://immich.test", apiKey: "k", source: "user" }),
}));
jest.mock("../../services/geo/nominatim", () => ({ reverseGeocode: async () => null }));

import { prisma } from "../../db";
import { scanPhotoJourneys } from "../../services/photoJourneys/scan";
import type { PlaceNameGeocoder } from "../../services/places/placeNameBackfill";
import { hashPassword } from "../../utils/password";

/**
 * A confirmed visit explains the photos taken at it (owner, 2026-12-11): the
 * scan grouped a customer visit's pictures with the next day's elsewhere, asked
 * about both days, and showed the already confirmed pictures as the preview.
 */
const OFFICE = { lat: 47.89192, lon: 11.72124 };
const INN = { lat: 47.83859, lon: 12.20793 };

const asset = (id: string, takenAt: string, at: { lat: number; lon: number }) => ({
  id,
  type: "IMAGE",
  fileCreatedAt: takenAt,
  originalFileName: `${id}.jpg`,
  mimeType: "image/jpeg",
  sizeBytes: 1,
  ...at,
});
const AT_OFFICE = ["14:17", "14:20", "14:44", "14:49"].map((t, i) =>
  asset(`office-${i}`, `2026-12-08T${t}:00.000Z`, OFFICE)
);
const AT_INN = ["12:00", "12:30", "13:00", "14:00"].map((t, i) =>
  asset(`inn-${i}`, `2026-12-09T${t}:00.000Z`, INN)
);

const silent: PlaceNameGeocoder = {
  searchEnglish: async () => null,
  reverseEnglish: async () => [],
  reverseDefault: async () => [],
};
const WINDOW = { since: new Date("2026-12-01T00:00:00Z"), until: new Date("2026-12-31T00:00:00Z") };

describe("photos a confirmed visit already explains", () => {
  let userId: string;
  let officeId: string;

  const scan = () => scanPhotoJourneys(userId, { ...WINDOW, geocoder: silent });
  const pending = () => prisma.photoJourney.findMany({ where: { userId, status: "pending" } });
  const confirmOffice = () =>
    prisma.placeVisit.create({
      data: {
        userId,
        placeId: officeId,
        visitedAt: new Date("2026-12-08T15:19:00Z"),
        visitedAtUtc: new Date("2026-12-08T14:19:00Z"),
        visitedZone: "Europe/Berlin",
        visitedPrecision: "minute",
      },
    });

  beforeAll(async () => {
    const passwordHash = await hashPassword("test-password");
    userId = (
      await prisma.user.create({ data: { username: `pj-explained-${Date.now()}`, passwordHash } })
    ).id;
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: userId } });
  });
  beforeEach(async () => {
    await prisma.photoJourney.deleteMany({ where: { userId } });
    await prisma.placeVisit.deleteMany({ where: { userId } });
    await prisma.place.deleteMany({ where: { userId } });
    const place = (name: string, at: { lat: number; lon: number }) =>
      prisma.place.create({ data: { userId, name, category: "other", ...at } });
    officeId = (await place("Office", OFFICE)).id;
    await place("Inn", INN);
    searchAssetsByDate.mockReset();
    searchAssetsByDate.mockResolvedValue({
      assets: [...AT_OFFICE, ...AT_INN],
      truncated: false,
    });
  });

  it("asks only about the other day, and shows none of the visit's pictures", async () => {
    await confirmOffice();
    await scan();
    const rows = await pending();
    expect(rows).toHaveLength(1);
    expect(rows[0].startDate.toISOString()).toBe("2026-12-09T12:00:00.000Z");
    expect(rows[0].photoCount).toBe(4);
    expect(rows[0].previewAssetIds).toEqual(["inn-0", "inn-1", "inn-2"]);
  });

  it("asks nothing when every picture belongs to the visit", async () => {
    await confirmOffice();
    searchAssetsByDate.mockResolvedValue({ assets: AT_OFFICE, truncated: false });
    await scan();
    expect(await pending()).toEqual([]);
  });

  it("withdraws a question asked before the visit was confirmed", async () => {
    await scan();
    expect((await pending()).map((r) => r.photoCount)).toEqual([8]);
    await confirmOffice();
    await scan();
    expect((await pending()).map((r) => r.photoCount)).toEqual([4]);
  });
});
