import { prisma } from "../../../db";
import { confirmZoneCompletion, undoZoneCompletion, zoneCompletionCard } from "../card";
import { createDryRun } from "../dryRun";
import { applyStep } from "../rowStep";
import { createUser } from "./fixture";
import { waitForRun } from "./helpers";

describe("Legacy flight duration safety", () => {
  let userId: string;
  beforeEach(async () => {
    userId = await createUser("duration-" + Date.now());
  });
  afterEach(async () => {
    await prisma.user.delete({ where: { id: userId } });
  });

  async function seed(hour: string) {
    const f = await prisma.flight.create({
      data: {
        userId,
        depTimeSemantics: "LEGACY_FAKE_UTC",
        arrTimeSemantics: "LEGACY_FAKE_UTC",
        depTimezone: "Europe/Berlin",
        arrTimezone: "Europe/Berlin",
        depIata: "FRA",
        arrIata: "BER",
        depName: "Frankfurt",
        arrName: "Berlin",
        depLat: 50.04,
        depLon: 8.57,
        arrLat: 52.36,
        arrLon: 13.5,
        departureTime: new Date("2026-10-25T" + hour + ":45:00Z"),
        arrivalTime: new Date("2026-10-25T" + hour + ":40:00Z"),
      },
    });
    const result = await createDryRun(userId);
    if (result.kind !== "created") throw new Error(result.kind);
    const row = await prisma.zoneCompletionRow.findFirstOrThrow({
      where: { runId: result.runId, rowId: f.id },
    });
    return { f, row, runId: result.runId };
  }

  it("distinguishes reversed local readings from a DST gap on new and saved previews", async () => {
    const flight = await prisma.flight.create({
      data: {
        userId,
        depTimeSemantics: "LEGACY_FAKE_UTC",
        arrTimeSemantics: "LEGACY_FAKE_UTC",
        depIata: "JFK",
        depName: "New York",
        depTimezone: "America/New_York",
        depLat: 40.64,
        depLon: -73.78,
        arrIata: "FRA",
        arrName: "Frankfurt",
        arrTimezone: "Europe/Berlin",
        arrLat: 50.04,
        arrLon: 8.57,
        departureTime: new Date("2026-07-12T10:00:00Z"),
        arrivalTime: new Date("2026-07-12T15:00:00Z"),
      },
    });
    const result = await createDryRun(userId);
    if (result.kind !== "created") throw new Error(result.kind);
    const row = await prisma.zoneCompletionRow.findFirstOrThrow({
      where: { runId: result.runId, rowId: flight.id },
    });
    const proposal = JSON.parse(JSON.stringify(row.proposal));
    const expected = { basis: "reversed", wallGap: false, defaultKey: "reading:utc" };
    expect(proposal.evidence).toMatchObject(expected);
    expect(proposal.options).toHaveLength(1);
    proposal.evidence.basis = "gap";
    proposal.evidence.wallGap = true;
    await prisma.zoneCompletionRow.update({ where: { id: row.id }, data: { proposal } });
    const card = await zoneCompletionCard(userId);
    expect(card!.sections.legacy_fake_utc.rows[0].evidence).toMatchObject(expected);
    expect(await confirmZoneCompletion(userId, result.runId, card!.confirmToken!)).toBe("started");
    expect(await waitForRun(result.runId, ["applied", "failed"])).toBe("applied");
    expect(await prisma.flight.findUniqueOrThrow({ where: { id: flight.id } })).toMatchObject({
      departureTime: flight.departureTime,
      arrivalTime: flight.arrivalTime,
      timeUnconfirmed: true,
    });
  });

  it("reports ordinary backwards times and blocks a persisted UTC tag-only write", async () => {
    const { row, runId } = await seed("15");
    expect(row).toMatchObject({ action: "report", exception: "classification_conflict" });
    const card = await zoneCompletionCard(userId);
    expect(await confirmZoneCompletion(userId, runId, card!.confirmToken!)).toBe("nothingToWrite");
    expect(
      await prisma.$transaction((tx) =>
        applyStep(tx, userId, [
          { ...row, proposal: { depTimeSemantics: "UTC", arrTimeSemantics: "UTC" } },
        ])
      )
    ).toEqual({ ok: false, reason: "changed" });
  });

  it("rejects unsafe UTC picks on pre-upgrade cards and round-trips the 55-minute default", async () => {
    const { f, row, runId } = await seed("02");
    const proposal = JSON.parse(JSON.stringify(row.proposal));
    expect(proposal.options.map((o: { key: string }) => o.key)).toEqual([
      "reading:wall|fold:arr-later",
    ]);
    proposal.options.push({
      key: "reading:utc",
      reading: "utc",
      values: { depTimeSemantics: "UTC", arrTimeSemantics: "UTC" },
    });
    await prisma.zoneCompletionRow.update({ where: { id: row.id }, data: { proposal } });
    const card = await zoneCompletionCard(userId);
    const options = card!.sections.legacy_fake_utc.rows[0].options;
    expect(options).toHaveLength(1);
    expect(options[0].flight).toEqual({
      departure: "2026-10-25 02:45 (UTC+02:00)",
      arrival: "2026-10-25 02:40 (UTC+01:00)",
      minutes: 55,
    });
    expect(
      await confirmZoneCompletion(userId, runId, card!.confirmToken!, { [row.id]: "reading:utc" })
    ).toBe("invalidChoice");
    expect(await confirmZoneCompletion(userId, runId, card!.confirmToken!)).toBe("started");
    expect(await waitForRun(runId, ["applied", "failed"])).toBe("applied");
    const read = () => prisma.flight.findUniqueOrThrow({ where: { id: f.id } });
    const after = await read();
    expect(after.arrivalTime!.getTime() - after.departureTime!.getTime()).toBe(55 * 60000);
    expect(await undoZoneCompletion(userId, runId)).toBe("started");
    expect(await waitForRun(runId, ["undone", "undo_failed"])).toBe("undone");
    expect(await read()).toMatchObject({
      arrivalTime: f.arrivalTime,
      departureTime: f.departureTime,
      depTimeSemantics: f.depTimeSemantics,
      arrTimeSemantics: f.arrTimeSemantics,
    });
  });
});
