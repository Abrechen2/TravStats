import { afterAll, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import {
  makeAccount,
  sharedPair,
  wipeShareTestAccounts,
  type TestAccount,
} from "./sharingFixtures";

/**
 * Owner decision 2026-11-28: a change from the other member of a linked trip no longer applies
 * itself. It waits as a pending change, grouped into ONE inbox item per trip and sender, until
 * the recipient confirms it. These tests run with the real default (`confirm`); the suites from
 * before keep testing the immediate apply through the test setup's instance default.
 */
describe("sharing — changes held for confirmation", () => {
  let anna: TestAccount;
  let ben: TestAccount;
  let pair: Awaited<ReturnType<typeof sharedPair>>;
  const savedDefault = process.env.SHARE_CHANGES_DEFAULT_MODE;

  beforeAll(() => {
    delete process.env.SHARE_CHANGES_DEFAULT_MODE;
  });

  beforeEach(async () => {
    await wipeShareTestAccounts();
    anna = await makeAccount("anna");
    ben = await makeAccount("ben");
    // The share itself is an accepted offer: set up with the old immediate apply.
    process.env.SHARE_CHANGES_DEFAULT_MODE = "auto";
    pair = await sharedPair(anna, ben);
    await put(anna, pair.full.flight.id, { notes: "settle" });
    delete process.env.SHARE_CHANGES_DEFAULT_MODE;
    await prisma.shareNotice.deleteMany({ where: { userId: { in: [anna.id, ben.id] } } });
    await prisma.sharePendingItem.deleteMany({ where: { userId: { in: [anna.id, ben.id] } } });
  });

  afterAll(async () => {
    process.env.SHARE_CHANGES_DEFAULT_MODE = savedDefault;
    await wipeShareTestAccounts();
    await prisma.$disconnect();
  });

  const put = (who: TestAccount, id: string, body: object) =>
    request(app).put(`/api/v1/flights/${id}`).set("Cookie", who.cookie).send(body).expect(200);
  const bensFlight = () =>
    prisma.flight.findFirstOrThrow({ where: { userId: ben.id, tripId: pair.memberTrip.id } });
  const pending = async (who: TestAccount) => {
    const res = await request(app)
      .get("/api/v1/sharing/pending")
      .set("Cookie", who.cookie)
      .expect(200);
    return res.body.data.items as {
      id: string;
      tripId: string;
      decidedAt: string | null;
      applied: number;
      rejected: number;
      actor: { id: string } | null;
      changes: {
        id: string;
        kind: string;
        field: string | null;
        downgrade: boolean;
        conflict: boolean;
        reason: string | null;
      }[];
    }[];
  };

  it("an incoming update stays pending and is not applied", async () => {
    await put(anna, pair.full.flight.id, { gate: "B12" });
    expect((await bensFlight()).gate).toBeNull();
    expect(await prisma.shareNotice.count({ where: { userId: ben.id } })).toBe(0);
    const [item] = await pending(ben);
    expect(item).toMatchObject({
      tripId: pair.memberTrip.id,
      actor: { id: anna.id },
      decidedAt: null,
    });
    expect(item.changes).toEqual([
      expect.objectContaining({ kind: "update", field: "gate", downgrade: false, conflict: false }),
    ]);
    // Own edits still go out at once: the writer holds nothing.
    expect(await pending(anna)).toHaveLength(0);
  });

  it("several updates group into one item, and a second update to a field replaces the first", async () => {
    await put(anna, pair.full.flight.id, { gate: "B12" });
    await put(anna, pair.full.flight.id, { terminal: "1" });
    await put(anna, pair.full.flight.id, { gate: "C7" });
    const items = await pending(ben);
    expect(items).toHaveLength(1);
    expect(items[0].changes.map((c) => c.field).sort()).toEqual(["gate", "terminal"]);
    const res = await request(app)
      .post(`/api/v1/sharing/pending/${items[0].id}/apply-all`)
      .set("Cookie", ben.cookie)
      .send({})
      .expect(200);
    expect(res.body.data).toMatchObject({ decided: 2, skipped: 0 });
    const copy = await bensFlight();
    expect(copy.gate).toBe("C7");
    expect(copy.terminal).toBe("1");
    // The second edit started from the first: no conflict was seen.
    expect(items[0].changes.every((c) => !c.conflict)).toBe(true);
    // The badge counts the trip's item once, however many changes it holds.
    const count = await request(app).get("/api/v1/sharing/inbox/count").set("Cookie", ben.cookie);
    expect(count.body.data.pendingItems).toBe(0);
  });

  it("apply all leaves a downgrade pending; reject leaves the data untouched", async () => {
    await put(anna, pair.full.flight.id, { gate: "B12" });
    const [first] = await pending(ben);
    await request(app)
      .post(`/api/v1/sharing/pending/${first.id}/apply-all`)
      .set("Cookie", ben.cookie)
      .send({})
      .expect(200);
    expect((await bensFlight()).gate).toBe("B12");

    // Anna empties the gate and sets a terminal: emptying is a downgrade.
    await put(anna, pair.full.flight.id, { gate: null, terminal: "2" });
    const [item] = await pending(ben);
    const gate = item.changes.find((c) => c.field === "gate")!;
    expect(gate.downgrade).toBe(true);
    const count = await request(app).get("/api/v1/sharing/inbox/count").set("Cookie", ben.cookie);
    expect(count.body.data.pendingItems).toBe(1);
    const res = await request(app)
      .post(`/api/v1/sharing/pending/${item.id}/apply-all`)
      .set("Cookie", ben.cookie)
      .send({})
      .expect(200);
    expect(res.body.data).toMatchObject({ decided: 1, skipped: 1 });
    let copy = await bensFlight();
    expect(copy.terminal).toBe("2");
    expect(copy.gate).toBe("B12");

    await request(app)
      .post(`/api/v1/sharing/pending/${item.id}/changes/${gate.id}/reject`)
      .set("Cookie", ben.cookie)
      .expect(200);
    copy = await bensFlight();
    expect(copy.gate).toBe("B12");
    const [done] = await pending(ben);
    expect(done).toMatchObject({ id: item.id, applied: 1, rejected: 1 });
    expect(done.decidedAt).not.toBeNull();
  });

  it("an incoming delete only notifies: the copy stays until the recipient removes it", async () => {
    await request(app)
      .delete(`/api/v1/flights/${pair.full.flight.id}`)
      .set("Cookie", anna.cookie)
      .expect(204);
    const copy = await bensFlight();
    const [item] = await pending(ben);
    expect(item.changes).toEqual([expect.objectContaining({ kind: "delete", reason: "deleted" })]);
    // "Alle übernehmen" is not a delete: only a delete named explicitly removes the copy.
    const all = await request(app)
      .post(`/api/v1/sharing/pending/${item.id}/apply-all`)
      .set("Cookie", ben.cookie)
      .send({})
      .expect(200);
    expect(all.body.data).toMatchObject({ decided: 0, skipped: 1 });
    expect(await prisma.flight.findUnique({ where: { id: copy.id } })).not.toBeNull();
    await request(app)
      .post(`/api/v1/sharing/pending/${item.id}/changes/${item.changes[0].id}/apply`)
      .set("Cookie", ben.cookie)
      .expect(200);
    expect(await prisma.flight.findUnique({ where: { id: copy.id } })).toBeNull();
  });

  it("a create followed by a delete cancels out", async () => {
    const res = await request(app)
      .post("/api/v1/flights")
      .set("Cookie", anna.cookie)
      .send({
        flightNumber: "TP1947",
        departure: { iata: "LIS", lat: 38.7742, lon: -9.1342 },
        arrival: { iata: "FRA", lat: 50.0379, lon: 8.5622 },
        departureLocal: "2025-05-08T13:00",
        arrivalLocal: "2025-05-08T17:00",
        depTimezone: "Europe/Lisbon",
        arrTimezone: "Europe/Berlin",
        tripId: pair.full.trip.id,
      })
      .expect(201);
    const shareKey = (await prisma.flight.findUniqueOrThrow({ where: { id: res.body.flight.id } }))
      .shareKey;
    expect(await prisma.flight.count({ where: { userId: ben.id, shareKey } })).toBe(0);
    const [item] = await pending(ben);
    expect(item.changes).toEqual([expect.objectContaining({ kind: "create" })]);

    await request(app)
      .delete(`/api/v1/flights/${res.body.flight.id}`)
      .set("Cookie", anna.cookie)
      .expect(204);
    expect(await pending(ben)).toHaveLength(0);
  });

  it("a confirmed create copies the entry as it is now", async () => {
    const res = await request(app)
      .post("/api/v1/flights")
      .set("Cookie", anna.cookie)
      .send({
        flightNumber: "TP1947",
        departure: { iata: "LIS", lat: 38.7742, lon: -9.1342 },
        arrival: { iata: "FRA", lat: 50.0379, lon: 8.5622 },
        departureLocal: "2025-05-08T13:00",
        arrivalLocal: "2025-05-08T17:00",
        depTimezone: "Europe/Lisbon",
        arrTimezone: "Europe/Berlin",
        tripId: pair.full.trip.id,
      })
      .expect(201);
    await put(anna, res.body.flight.id, { gate: "D4" });
    const [item] = await pending(ben);
    await request(app)
      .post(`/api/v1/sharing/pending/${item.id}/apply-all`)
      .set("Cookie", ben.cookie)
      .send({})
      .expect(200);
    const own = await prisma.flight.findUniqueOrThrow({ where: { id: res.body.flight.id } });
    const copy = await prisma.flight.findFirstOrThrow({
      where: { userId: ben.id, shareKey: own.shareKey },
    });
    expect(copy).toMatchObject({ tripId: pair.memberTrip.id, gate: "D4", flightNumber: "TP1947" });
  });

  it("both edited the same field: the pending change is a conflict", async () => {
    const copy = await bensFlight();
    await put(ben, copy.id, { gate: "A1" });
    await put(anna, pair.full.flight.id, { gate: "Z9" });
    const [item] = await pending(ben);
    expect(item.changes.find((c) => c.field === "gate")).toMatchObject({ conflict: true });
    expect((await bensFlight()).gate).toBe("A1");
  });

  it("the „sofort übernehmen“ setting keeps the old behaviour", async () => {
    await request(app)
      .put("/api/v1/sharing/pending/settings")
      .set("Cookie", ben.cookie)
      .send({ mode: "auto" })
      .expect(200);
    await put(anna, pair.full.flight.id, { gate: "B12" });
    expect((await bensFlight()).gate).toBe("B12");
    expect(await pending(ben)).toHaveLength(0);
    const notice = await prisma.shareNotice.findFirstOrThrow({ where: { userId: ben.id } });
    expect(notice.kind).toBe("updated");
    const settings = await request(app)
      .get("/api/v1/sharing/pending/settings")
      .set("Cookie", ben.cookie)
      .expect(200);
    expect(settings.body.data).toEqual({ mode: "auto", explicit: true });
  });

  it("an unknown change id is refused, never answered as a decision of nothing", async () => {
    await put(anna, pair.full.flight.id, { gate: "B12" });
    const [item] = await pending(ben);
    const rowId = item.changes[0].id.split(".")[0];
    await request(app)
      .post(`/api/v1/sharing/pending/${item.id}/changes/${rowId}.nosuchfield/apply`)
      .set("Cookie", ben.cookie)
      .expect(404);
    expect((await bensFlight()).gate).toBeNull();
    // A bare row id names every fact of the entry.
    await request(app)
      .post(`/api/v1/sharing/pending/${item.id}/changes/${rowId}/apply`)
      .set("Cookie", ben.cookie)
      .expect(200);
    expect((await bensFlight()).gate).toBe("B12");
  });

  it("leaving the trip drops the open items there, both ways", async () => {
    await put(anna, pair.full.flight.id, { gate: "B12" });
    await put(ben, (await bensFlight()).id, { terminal: "5" });
    expect(await pending(ben)).toHaveLength(1);
    expect(await pending(anna)).toHaveLength(1);
    await request(app)
      .post(`/api/v1/sharing/trips/${pair.memberTrip.id}/leave`)
      .set("Cookie", ben.cookie)
      .expect(200);
    expect(await prisma.sharePendingItem.count({ where: { handledAt: null } })).toBe(0);
  });

  it("apply after the trip left the group is refused and writes nothing", async () => {
    await put(anna, pair.full.flight.id, { gate: "B12" });
    const [item] = await pending(ben);
    // The trip leaves the group without the departure path (a stale item, however it survived).
    await prisma.trip.update({ where: { id: pair.memberTrip.id }, data: { shareGroupId: null } });
    await request(app)
      .post(`/api/v1/sharing/pending/${item.id}/apply-all`)
      .set("Cookie", ben.cookie)
      .send({})
      .expect(404);
    expect((await bensFlight()).gate).toBeNull();
  });

  it("apply after the consent was withdrawn is refused", async () => {
    await put(anna, pair.full.flight.id, { gate: "B12" });
    const [item] = await pending(ben);
    await prisma.shareConsent.updateMany({
      where: { OR: [{ requesterId: anna.id }, { targetId: anna.id }] },
      data: { status: "withdrawn" },
    });
    await request(app)
      .post(`/api/v1/sharing/pending/${item.id}/apply-all`)
      .set("Cookie", ben.cookie)
      .send({})
      .expect(404);
    expect((await bensFlight()).gate).toBeNull();
  });

  it("another account cannot decide someone's item", async () => {
    await put(anna, pair.full.flight.id, { gate: "B12" });
    const [item] = await pending(ben);
    await request(app)
      .post(`/api/v1/sharing/pending/${item.id}/apply-all`)
      .set("Cookie", anna.cookie)
      .send({})
      .expect(404);
    expect((await bensFlight()).gate).toBeNull();
  });

  it("closing moot changes re-checks under the lock: a real change that arrived after the load survives", async () => {
    // Both copies hold an event point first (applied at once), then Anna nudges it by ~5 m.
    process.env.SHARE_CHANGES_DEFAULT_MODE = "auto";
    await put(anna, pair.full.flight.id, { eventLat: 38.9, eventLon: -77.04 });
    delete process.env.SHARE_CHANGES_DEFAULT_MODE;
    await prisma.sharePendingItem.deleteMany({ where: { userId: ben.id } });
    await put(anna, pair.full.flight.id, { eventLat: 38.90005, eventLon: -77.04 });
    const [loaded] = await pending(ben);
    const moot = loaded.changes.filter((c) => (c as { moot?: boolean }).moot);
    expect(moot.length).toBeGreaterThan(0);
    expect(loaded.changes).toHaveLength(moot.length);
    // After the person's list was read, a visible change arrives.
    await put(anna, pair.full.flight.id, { gate: "Z9" });
    const res = await request(app)
      .post(`/api/v1/sharing/pending/${loaded.id}/reject-all`)
      .set("Cookie", ben.cookie)
      .send({ changeIds: moot.map((c) => c.id), onlyMoot: true })
      .expect(200);
    expect(res.body.data.decided).toBe(moot.length);
    const [after] = await pending(ben);
    expect(after.changes.map((c) => c.field)).toEqual(["gate"]);
    // Naming the gate too does not get it refused: it is not moot.
    const gate = after.changes[0];
    await request(app)
      .post(`/api/v1/sharing/pending/${after.id}/reject-all`)
      .set("Cookie", ben.cookie)
      .send({ changeIds: [gate.id], onlyMoot: true })
      .expect(200);
    expect((await pending(ben))[0].changes.map((c) => c.field)).toEqual(["gate"]);
    expect((await bensFlight()).gate).toBeNull();
  });
});
