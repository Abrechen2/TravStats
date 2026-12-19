/**
 * forgejo#447 finding 4: the zone completion placed a check-in time the hotel's clock skipped
 * (Berlin, 2027-03-28 02:30, the account picked a gap answer). The stay keeps its typed "02:30",
 * so an edit that does not touch the time re-read it as typed and was refused with
 * LOCAL_TIME_NONEXISTENT. An unchanged wall clock keeps the instant stored for it. Invented data.
 */
import { prisma } from "../../../db";
import { updateStayRecord } from "../stayWrites";

describe("editing a stay whose check-in the zone completion placed in a DST gap (forgejo#447)", () => {
  let userId: string;
  beforeAll(async () => {
    userId = (
      await prisma.user.create({
        data: { username: `stay-gapedit-${Date.now()}`, passwordHash: "x" },
      })
    ).id;
  });
  afterAll(async () => {
    await prisma.lodgingStay.deleteMany({ where: { userId } });
    await prisma.lodging.deleteMany({ where: { userId } });
    await prisma.user.delete({ where: { id: userId } });
    await prisma.$disconnect();
  });

  const gapStay = async () => {
    const l = await prisma.lodging.create({
      data: { userId, name: "Hotel Lueckenhaus", lat: 52.52, lon: 13.405 },
    });
    // What an applied "earlier" gap answer leaves behind.
    return prisma.lodgingStay.create({
      data: {
        userId,
        lodgingId: l.id,
        checkIn: new Date("2027-03-28T00:00:00.000Z"),
        checkInDate: new Date("2027-03-28T00:00:00.000Z"),
        checkInTime: "02:30",
        checkInAt: new Date("2027-03-28T00:30:00.000Z"),
        checkOut: new Date("2027-03-29T00:00:00.000Z"),
        checkOutDate: new Date("2027-03-29T00:00:00.000Z"),
        checkOutTime: "11:00",
        checkOutAt: new Date("2027-03-29T09:00:00.000Z"),
        stayZone: "Europe/Berlin",
      },
    });
  };

  it("saves an edit that does not send the time and keeps the stored instant", async () => {
    const stay = await gapStay();
    const after = await updateStayRecord(userId, stay, { notes: "Notiz" } as never);
    expect(after.checkInTime).toBe("02:30");
    expect(after.checkInAt?.toISOString()).toBe("2027-03-28T00:30:00.000Z");
  });

  it("saves an edit that resends the unchanged time and keeps the stored instant", async () => {
    const stay = await gapStay();
    const after = await updateStayRecord(userId, stay, {
      notes: "Notiz",
      checkIn: "2027-03-28T00:00:00.000Z",
      checkInTime: "02:30",
    } as never);
    expect(after.checkInAt?.toISOString()).toBe("2027-03-28T00:30:00.000Z");
  });

  it("still refuses a gap time the person types anew", async () => {
    const stay = await gapStay();
    await expect(
      updateStayRecord(userId, stay, { checkInTime: "02:45" } as never)
    ).rejects.toMatchObject({ code: "LOCAL_TIME_NONEXISTENT" });
  });
});
