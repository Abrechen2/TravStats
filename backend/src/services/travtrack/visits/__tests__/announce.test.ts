import { prisma } from "../../../../db";
import { hashPassword } from "../../../../utils/password";
import * as dispatcher from "../../../notifications/dispatcher";
import { announceVisitFinding } from "../announce";

/**
 * A new TravTrack visit finding that still waits for an answer is announced to the phones, trip
 * or not; one already answered, or with the stay inbox switched off, is not.
 */
const stamp = Date.now();
let userId: string;
let n = 0;
const spy = jest.spyOn(dispatcher, "notifyVisitFinding").mockResolvedValue();

const finding = async (over: Record<string, unknown> = {}) => {
  n += 1;
  const start = new Date(Date.now() - 3 * 3_600_000);
  const end = new Date(Date.now() - 2 * 3_600_000);
  return prisma.dawarichStay.create({
    data: {
      userId,
      fingerprint: `announce-${stamp}-${n}`,
      sourceStartAt: start,
      sourceEndAt: end,
      sourceLat: 48.1,
      sourceLon: 11.5,
      startAt: start,
      endAt: end,
      lat: 48.1,
      lon: 11.5,
      zone: "Europe/Berlin",
      pointCount: 0,
      evidence: { source: "travtrack" },
      name: "Kunde Müller GmbH",
      provider: "travtrack",
      ...over,
    },
  });
};

beforeAll(async () => {
  userId = (
    await prisma.user.create({
      data: { username: `announce-${stamp}`, passwordHash: await hashPassword("test-password") },
    })
  ).id;
});
beforeEach(() => spy.mockClear());
afterAll(async () => {
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

describe("announceVisitFinding", () => {
  it("announces a pending finding that has no trip", async () => {
    const row = await finding();
    expect(row.tripId).toBeNull();
    await announceVisitFinding(userId, row.fingerprint);
    expect(spy).toHaveBeenCalledWith(userId, {
      stayId: row.id,
      name: "Kunde Müller GmbH",
      endAt: row.endAt,
    });
  });

  it("stays quiet for a finding that was answered meanwhile", async () => {
    const row = await finding({ status: "accepted" });
    await announceVisitFinding(userId, row.fingerprint);
    expect(spy).not.toHaveBeenCalled();
  });

  it("stays quiet when the account switched stay suggestions off", async () => {
    const row = await finding();
    await prisma.userSettings.upsert({
      where: { userId },
      create: { userId, data: {}, staySuggestionsEnabled: false },
      update: { staySuggestionsEnabled: false },
    });
    await announceVisitFinding(userId, row.fingerprint);
    expect(spy).not.toHaveBeenCalled();
  });
});
