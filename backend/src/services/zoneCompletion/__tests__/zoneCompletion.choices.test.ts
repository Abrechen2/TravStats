import { prisma } from "../../../db";
import { toLocal } from "../../../shared/time/instant";
import { applyRun } from "../apply";
import { confirmZoneCompletion, undoZoneCompletion, zoneCompletionCard } from "../card";
import { createDryRun } from "../dryRun";
import { createUser, d } from "./fixture";
import { pick, readAll, rowsOf, waitForRun } from "./helpers";

/**
 * Per-entry choice (owner, 2026-12-12): a catalogue-vs-coordinate conflict and a typed wall clock
 * in Berlin's spring-forward gap are offered with their answers; only the picked entries are
 * written, an unpicked one stays byte-identical, undo restores, re-applying touches nothing.
 */

const BERLIN = { lat: 52.52, lon: 13.405 };
const PORT = "Hafen Grenzfall";
const local = (instant: Date | null, zone: string | null): string | null =>
  instant && zone ? toLocal(instant, zone).local.slice(0, 16) : null;

type Snap = Record<string, Array<{ id: string }>>;
const rowOf = (snap: Record<string, unknown>, table: string, id: string) =>
  (snap as Snap)[table].find((r) => r.id === id);

describe("zone completion: per-entry choice", () => {
  let userId: string;
  const ids: Record<string, string> = {};
  let runId: string;
  let before: Record<string, unknown>;

  beforeAll(async () => {
    userId = await createUser(`zc-choice-${Date.now()}`);
    const hotel = await prisma.lodging.create({
      data: { userId, name: "Hotel Muster", ...BERLIN },
    });
    const stay = (inDay: string, inTime: string) =>
      prisma.lodgingStay.create({
        data: {
          userId,
          lodgingId: hotel.id,
          checkIn: d(`${inDay}T00:00:00.000Z`),
          checkInDate: d(`${inDay}T00:00:00.000Z`),
          checkInTime: inTime,
        },
      });
    ids.gapPicked = (await stay("2027-03-28", "02:30")).id;
    ids.gapLeft = (await stay("2027-03-28", "02:45")).id;
    ids.plain = (await stay("2027-03-10", "15:00")).id;
    // The catalogue says Tokyo, the coordinates say Berlin: the job does not pick a side.
    const port = await prisma.port.create({
      data: { name: PORT, ...BERLIN, timezone: "Asia/Tokyo" },
    });
    const cruise = await prisma.cruise.create({
      data: { userId, departurePortId: port.id, startDay: d("2027-07-01T00:00:00.000Z") },
    });
    ids.cruise = cruise.id;
    const stop = (dayNumber: number, at: string) =>
      prisma.cruiseStop.create({
        data: { cruiseId: cruise.id, dayNumber, portId: port.id, arrivalTime: d(at) },
      });
    ids.stopPicked = (await stop(1, "2027-07-01T08:00:00.000Z")).id;
    ids.stopLeft = (await stop(2, "2027-07-02T09:00:00.000Z")).id;
  });

  afterAll(async () => {
    await prisma.user.delete({ where: { id: userId } });
    await prisma.port.deleteMany({ where: { name: PORT } });
  });

  it("offers the answers of a conflict and a DST gap, picks none and writes nothing", async () => {
    before = await readAll(userId);
    const outcome = await createDryRun(userId);
    runId = (outcome as { runId: string }).runId;
    const card = await zoneCompletionCard(userId);
    const row = (id: string, part = "row") =>
      Object.values(card!.sections)
        .flatMap((s) => s.rows)
        .find((r) => r.rowId === id && r.part === part);
    expect(row(ids.stopPicked)?.options.map((o) => o.key)).toEqual([
      "zone:Asia/Tokyo",
      "zone:Europe/Berlin",
    ]);
    const gap = row(ids.gapPicked);
    expect(gap?.options.map((o) => [o.key, o.sample?.after])).toEqual([
      ["zone:Europe/Berlin|gap:earlier", "2027-03-28T01:30"],
      ["zone:Europe/Berlin|gap:later", "2027-03-28T03:30"],
    ]);
    expect(gap?.zoneSource).not.toBe("chosen");
    expect(row(ids.cruise, "start")?.options.length).toBe(2);
    expect(await readAll(userId)).toEqual(before);
  });

  it("refuses an answer the card never offered and writes nothing", async () => {
    const card = await zoneCompletionCard(userId);
    const rows = await rowsOf(runId);
    const stopRow = pick(rows, ids.stopPicked)!;
    const plainRow = pick(rows, ids.plain)!;
    const token = card!.confirmToken!;
    for (const choices of [
      { [stopRow.id]: "zone:America/New_York" },
      { [plainRow.id]: "zone:Europe/Berlin" },
      { "00000000-0000-4000-8000-000000000000": "zone:Europe/Berlin" },
    ]) {
      expect(await confirmZoneCompletion(userId, runId, token, choices)).toBe("invalidChoice");
    }
    expect(await readAll(userId)).toEqual(before);
  });

  it("writes only the picked entries: local times read back identical, the rest byte-identical", async () => {
    const card = await zoneCompletionCard(userId);
    const rows = await rowsOf(runId);
    const choices = {
      [pick(rows, ids.stopPicked)!.id]: "zone:Europe/Berlin",
      [pick(rows, ids.gapPicked)!.id]: "zone:Europe/Berlin|gap:later",
    };
    expect(await confirmZoneCompletion(userId, runId, card!.confirmToken!, choices)).toBe(
      "started"
    );
    expect(await waitForRun(runId, ["applied", "failed"])).toBe("applied");

    const s = await prisma.cruiseStop.findUniqueOrThrow({ where: { id: ids.stopPicked } });
    expect([s.stopZone, local(s.arrivalUtc, s.stopZone)]).toEqual([
      "Europe/Berlin",
      "2027-07-01T08:00",
    ]);
    const g = await prisma.lodgingStay.findUniqueOrThrow({ where: { id: ids.gapPicked } });
    expect([g.stayZone, g.checkInAt, local(g.checkInAt, g.stayZone)]).toEqual([
      "Europe/Berlin",
      d("2027-03-28T01:30:00.000Z"),
      "2027-03-28T03:30",
    ]);
    const p = await prisma.lodgingStay.findUniqueOrThrow({ where: { id: ids.plain } });
    expect(local(p.checkInAt, p.stayZone)).toBe("2027-03-10T15:00");

    const after = await readAll(userId);
    expect(rowOf(after, "stays", ids.gapLeft)).toEqual(rowOf(before, "stays", ids.gapLeft));
    expect(rowOf(after, "cruiseStops", ids.stopLeft)).toEqual(
      rowOf(before, "cruiseStops", ids.stopLeft)
    );
    expect(rowOf(after, "cruises", ids.cruise)).toEqual(rowOf(before, "cruises", ids.cruise));
    const sources = (await rowsOf(runId)).filter((r) => r.zoneSource === "chosen");
    expect(sources.map((r) => r.status).sort()).toEqual(["applied", "applied"]);
  });

  it("re-applying is a no-op and a new dry run no longer offers the picked entries", async () => {
    const snapshot = await readAll(userId);
    expect(await applyRun(runId)).toBe(false);
    const card = await zoneCompletionCard(userId);
    expect(await confirmZoneCompletion(userId, runId, card!.confirmToken ?? "0".repeat(64))).toBe(
      "notOpen"
    );
    expect(await readAll(userId)).toEqual(snapshot);
    const again = await createDryRun(userId);
    const offered = (await rowsOf((again as { runId: string }).runId)).map((r) => r.rowId);
    expect(offered).toEqual(expect.arrayContaining([ids.gapLeft, ids.stopLeft]));
    expect(offered).not.toContain(ids.gapPicked);
    expect(offered).not.toContain(ids.stopPicked);
  });

  it("undo restores the picked entries", async () => {
    // The new dry run above superseded nothing that was applied; undo the applied run.
    expect(await undoZoneCompletion(userId, runId)).toBe("started");
    expect(await waitForRun(runId, ["undone", "undo_failed"])).toBe("undone");
    const after = await readAll(userId);
    const strip = (rows: unknown) =>
      (rows as Array<Record<string, unknown>>).map(({ updatedAt: _u, ...rest }) => rest);
    for (const table of ["stays", "cruises", "cruiseStops"]) {
      expect(strip(after[table])).toEqual(strip(before[table]));
    }
  });
});
