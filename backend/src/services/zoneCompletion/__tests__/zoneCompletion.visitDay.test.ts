import { prisma } from "../../../db";
import { tripForVisitDay, visitDay, visitLocalDay } from "../../places/visitTrip";
import { confirmZoneCompletion, undoZoneCompletion, zoneCompletionCard } from "../card";
import { createDryRun } from "../dryRun";
import { createUser, d } from "./fixture";
import { waitForRun } from "./helpers";

/**
 * forgejo#447 finding 5: a place visit the zone completion gave a zone must resolve to exactly
 * one local day and with it to the trip that day falls in. Invented place and times only.
 */
describe("zone completion: a completed visit has a travel day", () => {
  let userId: string;
  const ids: Record<string, string> = {};
  const SEOUL = { lat: 37.5665, lon: 126.978 };

  beforeAll(async () => {
    userId = await createUser(`zc-visitday-${Date.now()}`);
    const place = await prisma.place.create({ data: { userId, name: "Platz Beispiel", ...SEOUL } });
    await prisma.trip.create({
      data: {
        userId,
        name: "Reise Beispiel",
        startDate: d("2027-10-05T00:00:00.000Z"),
        endDate: d("2027-10-10T00:00:00.000Z"),
        startDay: d("2027-10-05T00:00:00.000Z"),
        endDay: d("2027-10-10T00:00:00.000Z"),
      },
    });
    const visit = async (key: string, data: Record<string, unknown>) => {
      ids[key] = (
        await prisma.placeVisit.create({ data: { userId, placeId: place.id, ...data } })
      ).id;
    };
    // An import text with an offset at a place whose zone was not known then: the instant is
    // real, the precision `unknown` (visitColumnsFromImportText). 01:30 on 05.10. in Seoul.
    await visit("importOffset", {
      visitedAt: d("2027-10-04T16:30:00.000Z"),
      visitedAtUtc: d("2027-10-04T16:30:00.000Z"),
      visitedPrecision: "unknown",
      writtenVia: "import",
    });
    // A Companion instant at a zone-less place (resolveTimeField: precision minute, no zone).
    await visit("companion", {
      visitedAt: d("2027-10-06T03:00:00.000Z"),
      visitedAtUtc: d("2027-10-06T03:00:00.000Z"),
      visitedPrecision: "minute",
      writtenVia: "companion",
    });
    // A web row without a precision: the wall clock 10:00 as fake UTC, the instant 01:00Z.
    await visit("webNoPrecision", {
      visitedAt: d("2027-10-07T10:00:00.000Z"),
      visitedAtUtc: d("2027-10-07T01:00:00.000Z"),
      writtenVia: "web",
    });
  });

  afterAll(async () => {
    await prisma.user.delete({ where: { id: userId } });
  });

  const read = (id: string) => prisma.placeVisit.findUniqueOrThrow({ where: { id } });

  it("resolves each completed visit to its local day and its trip, and undo restores", async () => {
    const outcome = await createDryRun(userId);
    if (outcome.kind !== "created") throw new Error(outcome.kind);
    const card = await zoneCompletionCard(userId);
    expect(await confirmZoneCompletion(userId, outcome.runId, card!.confirmToken!, {})).toBe(
      "started"
    );
    expect(await waitForRun(outcome.runId, ["applied", "failed"])).toBe("applied");

    const trip = await prisma.trip.findFirstOrThrow({ where: { userId } });
    const expected: Record<string, string> = {
      importOffset: "2027-10-05",
      companion: "2027-10-06",
      webNoPrecision: "2027-10-07",
    };
    const seen: Record<string, unknown> = {};
    const want: Record<string, unknown> = {};
    for (const [key, day] of Object.entries(expected)) {
      const v = await read(ids[key]);
      seen[key] = [
        v.visitedZone,
        visitLocalDay(v),
        visitDay(v),
        await tripForVisitDay(prisma, userId, v),
      ];
      want[key] = ["Asia/Seoul", day, day, trip.id];
    }
    expect(seen).toEqual(want);
    // The local day in the new zone (05.10., the UTC day is 04.10.) is re-cut too.
    const dirty = await prisma.$queryRaw<Array<{ n: bigint }>>`
      SELECT count(*) AS n FROM travtrack_dirty_days
      WHERE user_id = ${userId} AND day = '2027-10-05'::date`;
    expect(Number(dirty[0].n)).toBe(1);

    expect(await undoZoneCompletion(userId, outcome.runId)).toBe("started");
    expect(await waitForRun(outcome.runId, ["undone", "undo_failed"])).toBe("undone");
    const back = await prisma.placeVisit.findMany({ where: { userId }, orderBy: { id: "asc" } });
    expect(back.map((v) => [v.visitedZone, v.visitedPrecision]).sort()).toEqual(
      [
        [null, "minute"],
        [null, "unknown"],
        [null, null],
      ].sort()
    );
  });
});
