import { prisma } from "../../../db";
import { confirmZoneCompletion, undoZoneCompletion, zoneCompletionCard } from "../card";
import { createDryRun } from "../dryRun";
import { createUser, d } from "./fixture";
import { pick, rowsOf, waitForRun } from "./helpers";

/** The three guards the Codex review asked for (2026-12-12). */

describe("zone completion guards", () => {
  let userId: string;
  let portId: number;
  let stopId: string;

  beforeAll(async () => {
    userId = await createUser(`zc-guards-${Date.now()}`);
    const port = await prisma.port.create({
      data: { name: "Hafen Wächter", lat: 59.91, lon: 10.75, timezone: "Europe/Oslo" },
    });
    portId = port.id;
    const cruise = await prisma.cruise.create({ data: { userId } });
    stopId = (
      await prisma.cruiseStop.create({
        data: {
          cruiseId: cruise.id,
          dayNumber: 1,
          portId,
          arrivalTime: d("2027-07-01T08:00:00.000Z"),
        },
      })
    ).id;
  });

  afterAll(async () => {
    await prisma.user.delete({ where: { id: userId } });
    await prisma.port.delete({ where: { id: portId } });
  });

  it("two concurrent dry runs leave exactly one open card", async () => {
    await Promise.all([createDryRun(userId), createDryRun(userId)]);
    const open = await prisma.zoneCompletionRun.count({ where: { userId, status: "dry_run" } });
    expect(open).toBe(1);
  });

  it("a port corrected after the dry run invalidates the reviewed proposal", async () => {
    const card = await zoneCompletionCard(userId);
    await prisma.port.update({ where: { id: portId }, data: { timezone: "Europe/Stockholm" } });
    expect(await confirmZoneCompletion(userId, card!.run.id, card!.confirmToken!)).toBe("started");
    expect(await waitForRun(card!.run.id, ["applied", "failed"])).toBe("applied");
    expect(pick(await rowsOf(card!.run.id), stopId)?.status).toBe("skipped_changed");
    const stop = await prisma.cruiseStop.findUniqueOrThrow({ where: { id: stopId } });
    expect([stop.stopZone, stop.arrivalUtc]).toEqual([null, null]);
  });

  it("a failed undo is retried as an undo, never confirmed as an apply", async () => {
    const run = await prisma.zoneCompletionRun.findFirstOrThrow({
      where: { userId, status: "applied" },
    });
    await prisma.zoneCompletionRun.update({
      where: { id: run.id },
      data: { status: "undo_failed" },
    });
    const card = await zoneCompletionCard(userId);
    expect(card?.confirmToken).toBeNull();
    expect(await confirmZoneCompletion(userId, run.id, "0".repeat(64))).toBe("notOpen");
    expect(await undoZoneCompletion(userId, run.id)).toBe("started");
    expect(await waitForRun(run.id, ["undone", "undo_failed"])).toBe("undone");
  });
});
