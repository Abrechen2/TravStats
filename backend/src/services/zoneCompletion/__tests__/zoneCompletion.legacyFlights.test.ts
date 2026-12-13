import { prisma } from "../../../db";
import { toLocal } from "../../../shared/time/instant";
import { applyRun } from "../apply";
import { confirmZoneCompletion, undoZoneCompletion, zoneCompletionCard } from "../card";
import { createDryRun } from "../dryRun";
import { createLegacyFlights, type LegacyFixture } from "./legacyFlights.fixture";
import { createUser } from "./fixture";
import { pick, readAll, rowsOf, waitForRun } from "./helpers";

/**
 * "Altmarke-Flüge" (owner, 2026-12-12): each LEGACY_FAKE_UTC flight is offered with both readings
 * of its stored value; only the reading the account picks per row is written. The wall reading
 * keeps every local time exactly, the UTC reading only fixes the tag, unpicked flights stay
 * byte-identical, undo restores, re-applying touches nothing.
 */

const local = (at: Date | null, zone: string | null) =>
  at && zone ? toLocal(at, zone).local.slice(0, 16) : null;

type FlightSnap = { id: string; departureTime: string; arrivalTime: string };
const flightOf = (snap: Record<string, unknown>, id: string) =>
  (snap.flights as FlightSnap[]).find((f) => f.id === id) as FlightSnap;

describe("zone completion: legacy-tagged flights reviewed per row", () => {
  let userId: string;
  let fx: LegacyFixture;
  let runId: string;
  let before: Record<string, unknown>;

  beforeAll(async () => {
    userId = await createUser(`zc-legacy-${Date.now()}`);
    fx = await createLegacyFlights(userId);
  });

  afterAll(async () => {
    await prisma.user.delete({ where: { id: userId } });
  });

  it("offers both readings of each of the 12 flights with the flight-time check and the documents", async () => {
    before = await readAll(userId);
    runId = ((await createDryRun(userId)) as { runId: string }).runId;
    const card = await zoneCompletionCard(userId);
    const section = card!.sections.legacy_fake_utc;
    expect(section.count).toBe(12);
    const row = (id: string) => section.rows.find((r) => r.rowId === id)!;

    const first = row(fx.wall[0]);
    expect(first.options.map((o) => o.key)).toEqual(["reading:wall", "reading:utc"]);
    expect(first.zoneSource).toBeNull();
    const ev = first.evidence as Record<string, { hours: number; plausible: boolean } | number>;
    expect([ev.wall, ev.utc]).toEqual([
      { dep: "2026-04-10T10:00", arr: "2026-04-10T12:45", hours: 8.75, plausible: true },
      { dep: "2026-04-10T12:00", arr: "2026-04-10T08:45", hours: 2.75, plausible: false },
    ]);
    expect(ev.km).toBeGreaterThan(6000);

    const gap = row(fx.gap);
    expect(gap.options.map((o) => o.key)).toEqual(["reading:utc"]);
    expect(gap.evidence?.wallGap).toBe(true);
    expect(row(fx.withDocument).evidence?.documents).toEqual([
      {
        id: fx.documentId,
        name: "Buchung-Muster.pdf",
        url: `/api/v1/documents/${fx.documentId}/file`,
      },
    ]);
    expect(await readAll(userId)).toEqual(before);
  });

  it("writes only the picked reading per row: local times kept, the rest byte-identical", async () => {
    const rows = await rowsOf(runId);
    const id = (flightId: string) => pick(rows, flightId, "semantics")!.id;
    const wallPicks = [...fx.wall.slice(0, 3), fx.zoneless];
    // Picked, but edited since the dry run: the hash no longer holds, so it is skipped.
    const edited = fx.wall[3];
    const utcPicks = [...fx.converted.slice(0, 2), fx.gap];
    const left = [fx.wall[4], fx.wall[5], fx.converted[2], fx.withDocument];
    const choices = Object.fromEntries([
      ...[...wallPicks, edited].map((f) => [id(f), "reading:wall"]),
      ...utcPicks.map((f) => [id(f), "reading:utc"]),
      ...left.map((f) => [id(f), "keep"]),
    ]);
    const card = await zoneCompletionCard(userId);
    await prisma.flight.update({ where: { id: edited }, data: { notes: "nachgetragen" } });
    const editedBefore = await prisma.flight.findUniqueOrThrow({ where: { id: edited } });
    expect(await confirmZoneCompletion(userId, runId, card!.confirmToken!, choices)).toBe(
      "started"
    );
    expect(await waitForRun(runId, ["applied", "failed"])).toBe("applied");
    const after = await readAll(userId);

    for (const f of wallPicks) {
      const row = await prisma.flight.findUniqueOrThrow({ where: { id: f } });
      const was = flightOf(before, f);
      expect([row.depTimeSemantics, row.arrTimeSemantics]).toEqual(["UTC", "UTC"]);
      expect(local(row.departureTime, row.depTimezone)).toBe(was.departureTime.slice(0, 16));
      expect(local(row.arrivalTime, row.arrTimezone)).toBe(was.arrivalTime.slice(0, 16));
    }
    const filled = await prisma.flight.findUniqueOrThrow({ where: { id: fx.zoneless } });
    expect(filled.depTimezone).toBe("Europe/Berlin");
    for (const f of utcPicks) {
      const row = await prisma.flight.findUniqueOrThrow({ where: { id: f } });
      expect([row.depTimeSemantics, row.arrTimeSemantics]).toEqual(["UTC", "UTC"]);
      expect(row.departureTime?.toISOString()).toBe(flightOf(before, f).departureTime);
      expect(row.arrivalTime?.toISOString()).toBe(flightOf(before, f).arrivalTime);
    }
    for (const f of left) expect(flightOf(after, f)).toEqual(flightOf(before, f));
    expect(await prisma.flight.findUniqueOrThrow({ where: { id: edited } })).toEqual(editedBefore);
    expect(pick(await rowsOf(runId), edited, "semantics")?.status).toBe("skipped_changed");
  });

  it("re-applying is a no-op and a new dry run no longer offers the picked flights", async () => {
    const snapshot = await readAll(userId);
    expect(await applyRun(runId)).toBe(false);
    expect(await readAll(userId)).toEqual(snapshot);
    const again = (await createDryRun(userId)) as { runId: string };
    const offered = (await rowsOf(again.runId)).filter((r) => r.part === "semantics");
    expect(offered).toHaveLength(5);
  });

  it("undo restores every picked flight", async () => {
    expect(await undoZoneCompletion(userId, runId)).toBe("started");
    expect(await waitForRun(runId, ["undone", "undo_failed"])).toBe("undone");
    const strip = (rows: unknown) =>
      // `notes` is the edit the skipped flight received above; the undo never touches it.
      (rows as Array<Record<string, unknown>>).map(({ updatedAt: _u, notes: _n, ...rest }) => rest);
    expect(strip((await readAll(userId)).flights)).toEqual(strip(before.flights));
  });
});
