import { prisma } from "../../../db";
import { toLocal } from "../../../shared/time/instant";
import { applyRun } from "../apply";
import { confirmZoneCompletion, undoZoneCompletion, zoneCompletionCard } from "../card";
import { createDryRun } from "../dryRun";
import { zoneCompletionState } from "../state";
import { createMixedFixture, createUser, d } from "./fixture";
import { pick, readAll, rowsOf, waitForRun } from "./helpers";

/**
 * Acceptance (spec 2026-12-11-zone-completeness, job 2): rows of every classification, dry run
 * then apply, every local time read back identical, undo restores, re-apply is a no-op.
 */

const local = (instant: Date | null, zone: string | null): string | null =>
  instant && zone ? toLocal(instant, zone).local.slice(0, 16) : null;

describe("zone completion", () => {
  let userId: string;
  let ids: Record<string, string>;
  let runId: string;
  let beforeAll_: Record<string, unknown>;

  beforeAll(async () => {
    userId = await createUser(`zc-acceptance-${Date.now()}`);
    ids = await createMixedFixture(userId);
  });

  afterAll(async () => {
    await prisma.user.delete({ where: { id: userId } });
    await prisma.port.deleteMany({ where: { name: "Hafen Beispiel" } });
  });

  it("classifies every row in the dry run and writes no entry", async () => {
    beforeAll_ = await readAll(userId);
    const outcome = await createDryRun(userId);
    expect(outcome.kind).toBe("created");
    runId = (outcome as { runId: string }).runId;
    const rows = await rowsOf(runId);
    const verdict = (rowId: string, part = "row") => {
      const r = pick(rows, rowId, part);
      return r ? [r.action, r.exception, r.zone] : null;
    };

    expect(verdict(ids.fUtc, "dep")).toEqual(["write", null, "Europe/Berlin"]);
    expect(verdict(ids.fUtc, "arr")).toBeNull();
    expect(verdict(ids.fFake, "dep")).toBeNull();
    expect(verdict(ids.fFake, "semantics")).toEqual(["ask", "legacy_fake_utc", "Asia/Tokyo"]);
    // Entries the system cannot or need not ask about are not rows at all.
    expect(verdict(ids.fDateOnly, "arr")).toBeNull();
    expect(verdict(ids.fNoPlace, "dep")).toBeNull();
    expect(verdict(ids.sWall)).toEqual(["write", null, "Europe/Berlin"]);
    expect(verdict(ids.sGap)).toEqual(["ask", "dst_gap", "Europe/Berlin"]);
    expect(verdict(ids.sRepeat)).toEqual(["write", "repeated_hour", "Europe/Berlin"]);
    expect(verdict(ids.sDay)).toEqual(["write", null, "Europe/Berlin"]);
    expect(verdict(ids.sNoPlace)).toBeNull();
    expect(verdict(ids.vOk)).toEqual(["write", null, "Europe/Paris"]);
    expect(verdict(ids.vNoInstant)).toBeNull();
    expect(verdict(ids.vConflict)?.slice(0, 2)).toEqual(["report", "classification_conflict"]);
    expect(verdict(ids.cruise, "start")).toEqual(["write", null, "Europe/Oslo"]);
    expect(verdict(ids.cruise, "end")).toBeNull();
    expect(verdict(ids.cStop)).toEqual(["write", null, "Europe/Oslo"]);
    expect(verdict(ids.cSea)).toBeNull();
    expect(verdict(ids.tStop)).toEqual(["write", null, "Europe/Rome"]);
    expect(verdict(ids.tStation)).toEqual(["write", null, "Europe/Rome"]);
    expect(verdict(ids.tAmbiguous)?.slice(0, 2)).toEqual(["report", "day_anchor_ambiguous"]);

    expect(await readAll(userId)).toEqual(beforeAll_);
    expect((await zoneCompletionState(userId)).status).toBe("needsConfirmation");
  });

  it("refuses a confirmation whose token is not the shown card's", async () => {
    expect(await confirmZoneCompletion(userId, runId, "0".repeat(64))).toBe("tokenMismatch");
    expect(await readAll(userId)).toEqual(beforeAll_);
  });

  it("applies exactly the confirmed rows: every local time reads back identical, an entry edited since the dry run is skipped", async () => {
    await prisma.lodgingStay.update({ where: { id: ids.sDay }, data: { checkOutTime: "12:00" } });
    const card = await zoneCompletionCard(userId);
    expect(card?.run.id).toBe(runId);
    const fakeRow = pick(await rowsOf(runId), ids.fFake, "semantics")!;
    // An unpicked legacy flight gets its default reading; "keep" leaves it byte-identical.
    expect(
      await confirmZoneCompletion(userId, runId, card!.confirmToken!, { [fakeRow.id]: "keep" })
    ).toBe("started");
    expect(await waitForRun(runId, ["applied", "failed"])).toBe("applied");

    const f = await prisma.flight.findUniqueOrThrow({ where: { id: ids.fUtc } });
    expect(f.departureTime).toEqual(d("2027-05-02T08:00:00.000Z"));
    expect(local(f.departureTime, f.depTimezone)).toBe("2027-05-02T10:00");

    const s = await prisma.lodgingStay.findUniqueOrThrow({ where: { id: ids.sWall } });
    expect(local(s.checkInAt, s.stayZone)).toBe("2027-03-10T15:00");
    expect(local(s.checkOutAt, s.stayZone)).toBe("2027-03-12T11:00");
    const repeat = await prisma.lodgingStay.findUniqueOrThrow({ where: { id: ids.sRepeat } });
    expect(repeat.checkInAt).toEqual(d("2027-10-31T00:30:00.000Z"));

    const v = await prisma.placeVisit.findUniqueOrThrow({ where: { id: ids.vOk } });
    expect(v.visitedAtUtc).toEqual(d("2027-06-01T08:00:00.000Z"));
    expect(local(v.visitedAtUtc, v.visitedZone)).toBe("2027-06-01T10:00");

    const c = await prisma.cruiseStop.findUniqueOrThrow({ where: { id: ids.cStop } });
    expect(local(c.arrivalUtc, c.stopZone)).toBe("2027-07-01T08:00");
    expect(local(c.departureUtc, c.stopZone)).toBe("2027-07-01T17:00");
    const cruise = await prisma.cruise.findUniqueOrThrow({ where: { id: ids.cruise } });
    expect([cruise.startZone, cruise.endZone]).toEqual(["Europe/Oslo", null]);

    const t = await prisma.tripStop.findUniqueOrThrow({ where: { id: ids.tStop } });
    expect([local(t.startUtc, t.stopZone), t.precision]).toEqual(["2027-05-05T09:00", "minute"]);
    const st = await prisma.tripStop.findUniqueOrThrow({ where: { id: ids.tStation } });
    expect([local(st.startUtc, st.stopZone), st.precision]).toEqual(["2027-05-06T00:00", "day"]);

    const after = await readAll(userId);
    const untouched = (table: string, id: string) =>
      expect((after[table] as Array<{ id: string }>).find((r) => r.id === id)).toEqual(
        (beforeAll_[table] as Array<{ id: string }>).find((r) => r.id === id)
      );
    untouched("flights", ids.fFake);
    untouched("flights", ids.fDateOnly);
    untouched("flights", ids.fNoPlace);
    untouched("stays", ids.sGap);
    untouched("visits", ids.vConflict);
    untouched("tripStops", ids.tAmbiguous);
    const skipped = await prisma.lodgingStay.findUniqueOrThrow({ where: { id: ids.sDay } });
    expect(skipped.stayZone).toBeNull();
    expect(pick(await rowsOf(runId), ids.sDay)?.status).toBe("skipped_changed");

    const dirty = await prisma.travTrackDirtyDay.findMany({
      where: { userId },
      select: { day: true },
    });
    const days = dirty.map((r) => r.day.toISOString().slice(0, 10));
    expect(days).toEqual(expect.arrayContaining(["2027-03-09", "2027-03-18"]));
  });

  it("re-applying is a no-op, and a new dry run proposes only what is still open", async () => {
    const snapshot = await readAll(userId);
    expect(await applyRun(runId)).toBe(false);
    expect(await readAll(userId)).toEqual(snapshot);
    const again = await createDryRun(userId);
    const writes = (await rowsOf((again as { runId: string }).runId)).filter(
      (r) => r.action === "write"
    );
    expect(writes.map((r) => r.rowId)).toEqual([ids.sDay]);
  });

  it("undo restores the before-image of every entry nobody edited since", async () => {
    await prisma.placeVisit.update({ where: { id: ids.vOk }, data: { notes: "edited" } });
    expect(await undoZoneCompletion(userId, runId)).toBe("started");
    expect(await waitForRun(runId, ["undone", "failed"])).toBe("undone");

    const after = await readAll(userId);
    const strip = (rows: unknown) =>
      (rows as Array<Record<string, unknown>>).map(({ updatedAt: _u, ...rest }) => rest);
    for (const table of ["flights", "cruises", "cruiseStops", "tripStops"]) {
      expect(strip(after[table])).toEqual(strip(beforeAll_[table]));
    }
    const s = await prisma.lodgingStay.findUniqueOrThrow({ where: { id: ids.sWall } });
    expect([s.stayZone, s.checkInAt, s.checkOutAt]).toEqual([null, null, null]);
    const v = await prisma.placeVisit.findUniqueOrThrow({ where: { id: ids.vOk } });
    expect(v.visitedZone).toBe("Europe/Paris");
    expect(pick(await rowsOf(runId), ids.vOk)?.status).toBe("undo_skipped_edited");
  });
});
