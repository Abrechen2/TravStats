/**
 * rc.10 zone completeness: a stay at a hotel without a position keeps its
 * wall-clock time, says (coded) why it has no instant, and an edit never
 * wipes a zone the stay was stored with.
 */
import { prisma } from "../../../db";
import { createStayRecord, updateStayRecord } from "../stayWrites";
import { stayTimeWarnings } from "../timesDto";

describe("a stay without a hotel position (rc.10)", () => {
  let userId: string;
  beforeAll(async () => {
    userId = (
      await prisma.user.create({
        data: { username: `stay-nopos-${Date.now()}`, passwordHash: "x" },
      })
    ).id;
  });
  afterAll(async () => {
    await prisma.lodgingStay.deleteMany({ where: { userId } });
    await prisma.lodging.deleteMany({ where: { userId } });
    await prisma.user.delete({ where: { id: userId } });
    await prisma.$disconnect();
  });

  const lodging = (over: Record<string, unknown> = {}) =>
    prisma.lodging.create({ data: { userId, name: "Hotel", ...over } });
  const data = {
    checkIn: "2026-06-02T00:00:00.000Z",
    checkOut: "2026-06-04T00:00:00.000Z",
    checkInTime: "15:00",
  };

  it("keeps the wall clock and names the missing instant with TZ_UNRESOLVED", async () => {
    const l = await lodging();
    const stay = await createStayRecord(userId, l.id, data as never);
    expect(stay.checkInTime).toBe("15:00");
    expect(stay.checkInAt).toBeNull();
    expect(stayTimeWarnings(stay)).toEqual([{ code: "TZ_UNRESOLVED", field: "checkInTime" }]);
  });

  it("an edit keeps the stored zone and instant when the hotel lost its position", async () => {
    const l = await lodging({ lat: 35.55, lon: 139.78 });
    const stay = await createStayRecord(userId, l.id, data as never);
    expect(stay.stayZone).toBe("Asia/Tokyo");
    await prisma.lodging.update({ where: { id: l.id }, data: { lat: null, lon: null } });
    const after = await updateStayRecord(userId, stay, { notes: "x" } as never);
    expect(after.stayZone).toBe("Asia/Tokyo");
    expect(after.checkInAt?.toISOString()).toBe("2026-06-02T06:00:00.000Z");
    expect(stayTimeWarnings(after)).toEqual([]);
  });
});
