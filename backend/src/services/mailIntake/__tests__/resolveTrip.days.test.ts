/**
 * rc.10 zone completeness: a trip a mail import creates carries the typed day
 * columns next to its legacy anchors, like every other typed trip.
 */
import { prisma } from "../../../db";
import { resolveTrip } from "../results/create";

describe("resolveTrip new trip (rc.10)", () => {
  let userId: string;
  beforeAll(async () => {
    userId = (
      await prisma.user.create({
        data: { username: `mail-trip-days-${Date.now()}`, passwordHash: "x" },
      })
    ).id;
  });
  afterAll(async () => {
    await prisma.trip.deleteMany({ where: { userId } });
    await prisma.user.delete({ where: { id: userId } });
    await prisma.$disconnect();
  });

  it("writes start_day and end_day for a trip created from a mail", async () => {
    const id = await resolveTrip(
      userId,
      { newTrip: { name: "Mail trip" } },
      { startDate: "2026-06-02", endDate: "2026-06-09" }
    );
    const t = await prisma.trip.findUniqueOrThrow({ where: { id: id! } });
    expect(t.startDay?.toISOString().slice(0, 10)).toBe("2026-06-02");
    expect(t.endDay?.toISOString().slice(0, 10)).toBe("2026-06-09");
  });

  it("falls back to the start day for the end and leaves undated mails undated", async () => {
    const one = await resolveTrip(
      userId,
      { newTrip: { name: "One day" } },
      { startDate: "2026-07-01", endDate: null }
    );
    const t = await prisma.trip.findUniqueOrThrow({ where: { id: one! } });
    expect(t.endDay?.toISOString().slice(0, 10)).toBe("2026-07-01");
    const none = await resolveTrip(
      userId,
      { newTrip: { name: "No dates" } },
      { startDate: null, endDate: null }
    );
    const u = await prisma.trip.findUniqueOrThrow({ where: { id: none! } });
    expect(u.startDay).toBeNull();
  });
});
