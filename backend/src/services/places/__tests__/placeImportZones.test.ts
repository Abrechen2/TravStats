import { prisma } from "../../../db";
import { commitPlaceImport } from "../placeImportCommit";
import type { PlaceImportCandidate } from "../../../schemas/placeImport";

/**
 * ADR 0002 / rc.10 zone completeness: a visit the POI import writes carries the
 * place's zone, the real instant and a precision, like the form path. The
 * legacy `visitedAt` keeps the wall clock the file named.
 */
const row = (over: Partial<PlaceImportCandidate>): PlaceImportCandidate => ({
  sourceRowIndex: 0,
  name: "Colosseum",
  lat: 41.8902,
  lon: 12.4922,
  ...over,
});

describe("POI import writes the visit's zone (rc.10)", () => {
  let userId: string;
  beforeEach(async () => {
    const user = await prisma.user.create({
      data: { username: `poi-zone-${Date.now()}-${Math.random()}`, passwordHash: "x" },
    });
    userId = user.id;
  });
  afterEach(async () => {
    await prisma.place.deleteMany({ where: { userId } });
    await prisma.importBatch.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  const visitOf = async () => {
    const [v] = await prisma.placeVisit.findMany({ where: { userId } });
    return v;
  };

  it("stores zone, real instant and precision for a dated row; the local time is unchanged", async () => {
    await commitPlaceImport(userId, "csv", null, [
      row({ visitedAt: "2024-05-03T14:30:00" }),
    ]);
    const v = await visitOf();
    expect(v.visitedZone).toBe("Europe/Rome");
    expect(v.visitedAtUtc?.toISOString()).toBe("2024-05-03T12:30:00.000Z");
    expect(v.visitedPrecision).toBe("minute");
    expect(v.writtenVia).toBe("import");
    expect(v.visitedAt?.toISOString()).toBe("2024-05-03T14:30:00.000Z");
  });

  it("stores a date-only row as a day in the place's zone, with precision day", async () => {
    await commitPlaceImport(userId, "csv", null, [row({ visitedAt: "2024-05-03" })]);
    const v = await visitOf();
    expect(v.visitedZone).toBe("Europe/Rome");
    expect(v.visitedPrecision).toBe("day");
  });

  it("reads an instant with an offset into the place's wall clock", async () => {
    await commitPlaceImport(userId, "csv", null, [row({ visitedAt: "2024-05-03T12:30:00Z" })]);
    const v = await visitOf();
    expect(v.visitedAtUtc?.toISOString()).toBe("2024-05-03T12:30:00.000Z");
    expect(v.visitedAt?.toISOString()).toBe("2024-05-03T14:30:00.000Z");
    expect(v.visitedZone).toBe("Europe/Rome");
  });

  it("marks a visit at a place with no zone unknown instead of reading it as UTC", async () => {
    await commitPlaceImport(userId, "csv", null, [
      row({ lat: 95, lon: 12, visitedAt: "2024-05-03T14:30:00" }),
    ]);
    const v = await visitOf();
    expect(v.visitedZone).toBeNull();
    expect(v.visitedAtUtc).toBeNull();
    expect(v.visitedPrecision).toBe("unknown");
  });
});
