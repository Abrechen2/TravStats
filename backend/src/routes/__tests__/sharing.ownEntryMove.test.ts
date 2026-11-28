import { afterAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import type { Prisma } from "../../prisma";
import { backfillSharedFerries } from "../../services/sharing/backfillFerries";
import { propagateDelete, propagateWrite, shareSnapshot } from "../../services/sharing/propagate";
import { resolveDuplicate } from "../../services/sharing/duplicateNotice";
import { leaveGroup, shareTrip } from "../../services/sharing/shareTrip";
import { deleteOwnCopy, undoNotice } from "../../services/sharing/undo";
import {
  linkWithConsent,
  makeAccount,
  makeFullTrip,
  sharedPair,
  wipeShareTestAccounts,
  type TestAccount,
} from "./sharingFixtures";

/**
 * 2026-11-28 incident: accepting a trip MOVED the recipient's own flights and crossings from their
 * other trips into the new one (owner decision 2026-10-16), and a later delete of that trip's
 * "copies" deleted 25 originals. An own entry on another trip now stays where it is and the
 * shared trip gets a copy; an unfiled one is still joined. Entries an older version moved in are
 * returned to their trip when the shared trip is left or deleted, and their notice's undo still
 * works.
 */
describe("sharing — the recipient's own entry on another trip is never moved", () => {
  jest.setTimeout(30_000);
  let anna: TestAccount;
  let ben: TestAccount;

  beforeEach(async () => {
    await wipeShareTestAccounts();
    anna = await makeAccount("anna-move");
    ben = await makeAccount("ben-move");
  });
  afterAll(async () => {
    await wipeShareTestAccounts();
    await prisma.$disconnect();
  });

  const tp576 = (userId: string, tripId: string, seatNumber?: string) =>
    prisma.flight.create({
      data: {
        userId,
        tripId,
        flightNumber: "TP576",
        depIata: "LIS",
        arrIata: "FRA",
        depLat: 38.7742,
        depLon: -9.1342,
        arrLat: 50.0379,
        arrLon: 8.5622,
        departureTime: new Date("2025-05-08T18:00:00.000Z"),
        depTimezone: "Europe/Lisbon",
        ...(seatNumber ? { seatNumber } : {}),
      },
    });

  const tp576Unfiled = (userId: string) =>
    prisma.flight.create({
      data: {
        userId,
        flightNumber: "TP576",
        depIata: "LIS",
        arrIata: "FRA",
        depLat: 38.7742,
        depLon: -9.1342,
        arrLat: 50.0379,
        arrLon: 8.5622,
        departureTime: new Date("2025-05-08T18:00:00.000Z"),
        depTimezone: "Europe/Lisbon",
      },
    });

  /** Ben's TP576 on his own "Lissabon allein" trip, Anna's on the shared one, propagated. */
  async function bensFlightOnOtherTrip() {
    const pair = await sharedPair(anna, ben);
    const other = await prisma.trip.create({ data: { userId: ben.id, name: "Lissabon allein" } });
    const bens = await tp576(ben.id, other.id, "BEN-SEAT");
    const annas = await tp576(anna.id, pair.full.trip.id);
    await propagateWrite(prisma, anna.id, "flight", annas.id);
    return { ...pair, other, bens, annas };
  }

  /**
   * The state a version before 2026-11-28 left behind: Ben's own flight moved onto the shared
   * trip, keyed, and a `created` notice naming the trip it came from.
   */
  async function bensFlightMovedInByOldVersion() {
    const setup = await bensFlightOnOtherTrip();
    const key = (await prisma.flight.findUniqueOrThrow({ where: { id: setup.annas.id } }))
      .shareKey as string;
    await prisma.flight.deleteMany({ where: { userId: ben.id, shareKey: key } });
    await prisma.flight.update({
      where: { id: setup.bens.id },
      data: { tripId: setup.memberTrip.id, shareKey: key },
    });
    const notice = await createdNotice();
    await prisma.shareNotice.update({
      where: { id: notice.id },
      data: {
        after: {
          ...(notice.after as Record<string, unknown>),
          entryId: setup.bens.id,
          joined: true,
          movedFrom: { tripId: setup.other.id, tripName: setup.other.name },
        } as Prisma.InputJsonValue,
      },
    });
    return setup;
  }

  const crossingFor = (userId: string, tripId: string) =>
    prisma.ferryJourney.create({
      data: {
        userId,
        tripId,
        operator: "Fjord Line",
        depStationName: "Hirtshals",
        depLat: 57.5927,
        depLon: 9.9628,
        depTimezone: "Europe/Copenhagen",
        arrStationName: "Bergen",
        arrLat: 60.3958,
        arrLon: 5.3141,
        arrTimezone: "Europe/Oslo",
        departureTime: new Date("2026-07-01T18:00:00Z"),
        status: "scheduled",
      },
    });

  const createdNotice = () =>
    prisma.shareNotice.findFirstOrThrow({
      where: { userId: ben.id, kind: "created", entityType: "flight" },
    });

  it("leaves Ben's flight on his other trip and gives the shared trip a copy that Anna's change reaches", async () => {
    const { memberTrip, other, bens, annas } = await bensFlightOnOtherTrip();

    const untouched = await prisma.flight.findUniqueOrThrow({ where: { id: bens.id } });
    expect(untouched.tripId).toBe(other.id);
    expect(untouched.shareKey).toBeNull();
    expect(untouched.seatNumber).toBe("BEN-SEAT");
    const key = (await prisma.flight.findUniqueOrThrow({ where: { id: annas.id } })).shareKey;
    const copy = await prisma.flight.findFirstOrThrow({
      where: { userId: ben.id, tripId: memberTrip.id, flightNumber: "TP576" },
    });
    expect(copy.id).not.toBe(bens.id);
    expect(copy.shareKey).toBe(key);
    const after = (await createdNotice()).after as Record<string, unknown>;
    expect(after.joined).toBeUndefined();
    expect(after.movedFrom).toBeUndefined();

    const before = await shareSnapshot(prisma, "flight", annas.id);
    await prisma.flight.update({ where: { id: annas.id }, data: { aircraft: "A321neo" } });
    await propagateWrite(prisma, anna.id, "flight", annas.id, before);
    const reached = await prisma.flight.findUniqueOrThrow({ where: { id: copy.id } });
    expect(reached.aircraft).toBe("A321neo");
    const own = await prisma.flight.findUniqueOrThrow({ where: { id: bens.id } });
    expect(own.aircraft).toBeNull();
  });

  it("leaves it on its trip on a share too, with a copy and a possible-duplicate notice", async () => {
    const full = await makeFullTrip(anna);
    const other = await prisma.trip.create({ data: { userId: ben.id, name: "Portugal 2025" } });
    const bens = await prisma.flight.create({
      data: {
        userId: ben.id,
        tripId: other.id,
        flightNumber: "TP 571",
        depIata: "FRA",
        arrIata: "LIS",
        depLat: 50.0379,
        depLon: 8.5622,
        arrLat: 38.7742,
        arrLon: -9.1342,
        departureTime: new Date("2025-05-01T05:30:00.000Z"),
        depTimezone: "Europe/Berlin",
      },
    });
    const companion = await linkWithConsent(anna, ben);
    await shareTrip(anna.id, full.trip.id, companion.id);

    const bensTrip = await prisma.trip.findFirstOrThrow({
      where: { userId: ben.id, shareGroupId: { not: null } },
    });
    const stayed = await prisma.flight.findUniqueOrThrow({ where: { id: bens.id } });
    expect(stayed.tripId).toBe(other.id);
    expect(stayed.shareKey).toBeNull();
    const copies = await prisma.flight.count({
      where: { userId: ben.id, tripId: bensTrip.id, shareKey: { not: null } },
    });
    expect(copies).toBeGreaterThan(0);
    // The copy is told as possibly a duplicate of the flight on "Portugal 2025".
    const notices = await prisma.shareNotice.findMany({
      where: { userId: ben.id, kind: "created", entityType: "flight" },
    });
    expect(notices.map((n) => (n.after as Record<string, unknown>).possibleDuplicate)).toEqual([
      expect.objectContaining({ entryId: bens.id, tripId: other.id, tripName: "Portugal 2025" }),
    ]);
  });

  it("deleting the shared trip after the copy leaves Ben's original flight on its own trip", async () => {
    const { memberTrip, other, bens } = await bensFlightOnOtherTrip();

    await request(app)
      .delete(`/api/v1/trips/${memberTrip.id}`)
      .set("Cookie", ben.cookie)
      .expect(204);

    const original = await prisma.flight.findUniqueOrThrow({ where: { id: bens.id } });
    expect(original.tripId).toBe(other.id);
    expect(original.seatNumber).toBe("BEN-SEAT");
  });

  it("deleting the shared trip returns a flight an older version moved in to the trip it came from", async () => {
    const { memberTrip, other, bens } = await bensFlightMovedInByOldVersion();

    await request(app)
      .delete(`/api/v1/trips/${memberTrip.id}`)
      .set("Cookie", ben.cookie)
      .expect(204);

    const back = await prisma.flight.findUniqueOrThrow({ where: { id: bens.id } });
    expect(back.tripId).toBe(other.id);
    expect(back.shareKey).toBeNull();
    expect((await createdNotice()).undoneAt).not.toBeNull();
  });

  it("leaving the group returns a flight an older version moved in to the trip it came from", async () => {
    const { memberTrip, other, bens } = await bensFlightMovedInByOldVersion();

    await leaveGroup(ben.id, memberTrip.id);

    const back = await prisma.flight.findUniqueOrThrow({ where: { id: bens.id } });
    expect(back.tripId).toBe(other.id);
    expect(back.shareKey).toBeNull();
  });

  it("undoing the notice moves it back and unlinks it", async () => {
    const { other, bens } = await bensFlightMovedInByOldVersion();
    const notice = await createdNotice();

    await undoNotice(ben.id, notice.id);

    const back = await prisma.flight.findUniqueOrThrow({ where: { id: bens.id } });
    expect(back.tripId).toBe(other.id);
    expect(back.shareKey).toBeNull();
    expect(back.seatNumber).toBe("BEN-SEAT");
    const done = await prisma.shareNotice.findUniqueOrThrow({ where: { id: notice.id } });
    expect(done.undoneAt).not.toBeNull();
  });

  it("undoes silently towards the others: Anna gets no notice and her original is untouched", async () => {
    const { annas } = await bensFlightMovedInByOldVersion();
    const notice = await createdNotice();
    const before = await prisma.flight.findUniqueOrThrow({ where: { id: annas.id } });
    const annasNotices = await prisma.shareNotice.count({ where: { userId: anna.id } });

    await undoNotice(ben.id, notice.id);

    expect(await prisma.shareNotice.count({ where: { userId: anna.id } })).toBe(annasNotices);
    const after = await prisma.flight.findUniqueOrThrow({ where: { id: annas.id } });
    expect(after).toEqual(before);
  });

  it("puts it back unkeyed on a trip of another share group, with no copies made there", async () => {
    const { other, bens } = await bensFlightMovedInByOldVersion();
    // Ben's previous trip has since been shared with Carl.
    const carl = await makeAccount("carl-move");
    const otherGroup = await prisma.tripShareGroup.create({ data: { createdById: ben.id } });
    await prisma.trip.update({ where: { id: other.id }, data: { shareGroupId: otherGroup.id } });
    await prisma.trip.create({
      data: { userId: carl.id, name: "Lissabon allein", shareGroupId: otherGroup.id },
    });
    await linkWithConsent(ben, carl);
    const notice = await createdNotice();

    await undoNotice(ben.id, notice.id);

    const back = await prisma.flight.findUniqueOrThrow({ where: { id: bens.id } });
    expect(back.tripId).toBe(other.id);
    expect(back.shareKey).toBeNull();
    expect(await prisma.flight.count({ where: { userId: carl.id } })).toBe(0);
    expect(await prisma.shareNotice.count({ where: { userId: carl.id } })).toBe(0);
  });

  it("leaves an own flight on a trip of ANOTHER share group alone: no move, no copy, no notice", async () => {
    const pair = await sharedPair(anna, ben);
    const groupB = await prisma.tripShareGroup.create({ data: { createdById: ben.id } });
    const bTrip = await prisma.trip.create({
      data: { userId: ben.id, name: "Lissabon mit Carl", shareGroupId: groupB.id },
    });
    const bens = await tp576(ben.id, bTrip.id);
    const annas = await tp576(anna.id, pair.full.trip.id);

    await propagateWrite(prisma, anna.id, "flight", annas.id);

    const untouched = await prisma.flight.findUniqueOrThrow({ where: { id: bens.id } });
    expect(untouched.tripId).toBe(bTrip.id);
    expect(untouched.shareKey).toBeNull();
    expect(await prisma.flight.count({ where: { userId: ben.id, flightNumber: "TP576" } })).toBe(1);
    expect(
      await prisma.shareNotice.count({
        where: { userId: ben.id, kind: "created", entityType: "flight" },
      })
    ).toBe(0);
  });

  it("joins an eligible own flight even when an ineligible one is found first", async () => {
    const pair = await sharedPair(anna, ben);
    const groupB = await prisma.tripShareGroup.create({ data: { createdById: ben.id } });
    const bTrip = await prisma.trip.create({
      data: { userId: ben.id, name: "Lissabon mit Carl", shareGroupId: groupB.id },
    });
    // Same flight logged twice by Ben: the earlier row sits in group B, the later one is unfiled.
    const inB = await tp576(ben.id, bTrip.id);
    const unfiled = await prisma.flight.create({
      data: {
        userId: ben.id,
        flightNumber: "TP576",
        depIata: "LIS",
        arrIata: "FRA",
        depLat: 38.7742,
        depLon: -9.1342,
        arrLat: 50.0379,
        arrLon: 8.5622,
        departureTime: new Date("2025-05-08T18:05:00.000Z"),
        depTimezone: "Europe/Lisbon",
      },
    });
    const annas = await tp576(anna.id, pair.full.trip.id);

    await propagateWrite(prisma, anna.id, "flight", annas.id);

    const key = (await prisma.flight.findUniqueOrThrow({ where: { id: annas.id } })).shareKey;
    const joined = await prisma.flight.findUniqueOrThrow({ where: { id: unfiled.id } });
    expect(joined.shareKey).toBe(key);
    expect(joined.tripId).toBe(pair.memberTrip.id);
    const untouched = await prisma.flight.findUniqueOrThrow({ where: { id: inB.id } });
    expect(untouched.tripId).toBe(bTrip.id);
    expect(untouched.shareKey).toBeNull();
    expect(await prisma.flight.count({ where: { userId: ben.id, flightNumber: "TP576" } })).toBe(2);
  });

  it("leaves an own crossing on a trip of another share group in that group during the ferry backfill", async () => {
    const annasTrip = await prisma.trip.create({ data: { userId: anna.id, name: "Fjorde" } });
    const companion = await linkWithConsent(anna, ben);
    await shareTrip(anna.id, annasTrip.id, companion.id);
    const groupB = await prisma.tripShareGroup.create({ data: { createdById: ben.id } });
    const bTrip = await prisma.trip.create({
      data: { userId: ben.id, name: "Norwegen mit Carl", shareGroupId: groupB.id },
    });
    const bens = await crossingFor(ben.id, bTrip.id);
    await crossingFor(anna.id, annasTrip.id);

    const result = await backfillSharedFerries({ apply: true });

    expect(result).toMatchObject({ joined: 0, moved: 0, copied: 0 });
    const stayed = await prisma.ferryJourney.findUniqueOrThrow({ where: { id: bens.id } });
    expect(stayed.tripId).toBe(bTrip.id);
    expect(await prisma.ferryJourney.count({ where: { userId: ben.id } })).toBe(1);
    expect(
      await prisma.shareNotice.count({
        where: { userId: ben.id, kind: "created", entityType: "ferry" },
      })
    ).toBe(0);
  });

  it("answers a second undo of the move-in with 'already undone'", async () => {
    await bensFlightMovedInByOldVersion();
    const notice = await createdNotice();
    await undoNotice(ben.id, notice.id);
    await expect(undoNotice(ben.id, notice.id)).rejects.toMatchObject({
      statusCode: 409,
      code: "SHARE_UNDO_UNAVAILABLE",
      message: "This change was already undone",
    });
  });

  it("refuses the undo cleanly when the trip it came from is gone, and keeps the entry", async () => {
    const { other, bens, memberTrip } = await bensFlightMovedInByOldVersion();
    const notice = await createdNotice();
    const keyed = await prisma.flight.findUniqueOrThrow({ where: { id: bens.id } });
    await prisma.trip.delete({ where: { id: other.id } });

    await expect(undoNotice(ben.id, notice.id)).rejects.toMatchObject({
      statusCode: 409,
      code: "SHARE_UNDO_UNAVAILABLE",
    });

    const kept = await prisma.flight.findUniqueOrThrow({ where: { id: bens.id } });
    expect(kept.tripId).toBe(memberTrip.id);
    expect(kept.shareKey).toBe(keyed.shareKey);
    const open = await prisma.shareNotice.findUniqueOrThrow({ where: { id: notice.id } });
    expect(open.undoneAt).toBeNull();
  });

  it("keeps the key through Ben's next own edit", async () => {
    const { bens, annas } = await bensFlightMovedInByOldVersion();
    const key = (await prisma.flight.findUniqueOrThrow({ where: { id: annas.id } })).shareKey;

    const before = await shareSnapshot(prisma, "flight", bens.id);
    await prisma.flight.update({ where: { id: bens.id }, data: { seatNumber: "15A" } });
    await propagateWrite(prisma, ben.id, "flight", bens.id, before);

    const edited = await prisma.flight.findUniqueOrThrow({ where: { id: bens.id } });
    expect(edited.shareKey).toBe(key);
  });

  it("leaves Ben's crossing on his other trip during the ferry backfill, copies it, and a delete of the shared trip keeps it", async () => {
    const annasTrip = await prisma.trip.create({ data: { userId: anna.id, name: "Fjorde" } });
    const companion = await linkWithConsent(anna, ben);
    await shareTrip(anna.id, annasTrip.id, companion.id);
    const bensOther = await prisma.trip.create({ data: { userId: ben.id, name: "Norwegen" } });
    await crossingFor(anna.id, annasTrip.id);
    const bens = await crossingFor(ben.id, bensOther.id);

    const result = await backfillSharedFerries({ apply: true });
    expect(result).toMatchObject({ keyed: 1, joined: 0, moved: 0, copied: 1 });
    const untouched = await prisma.ferryJourney.findUniqueOrThrow({ where: { id: bens.id } });
    expect(untouched.tripId).toBe(bensOther.id);
    expect(untouched.shareKey).toBeNull();
    const bensShared = await prisma.trip.findFirstOrThrow({
      where: { userId: ben.id, shareGroupId: { not: null } },
    });
    const copy = await prisma.ferryJourney.findFirstOrThrow({
      where: { userId: ben.id, tripId: bensShared.id },
    });
    expect(copy.id).not.toBe(bens.id);

    await request(app)
      .delete(`/api/v1/trips/${bensShared.id}`)
      .set("Cookie", ben.cookie)
      .expect(204);
    const kept = await prisma.ferryJourney.findUniqueOrThrow({ where: { id: bens.id } });
    expect(kept.tripId).toBe(bensOther.id);
  });

  it("deleting the shared trip after an unfiled flight was joined keeps that flight, unfiled again", async () => {
    const pair = await sharedPair(anna, ben);
    const unfiled = await prisma.flight.create({
      data: {
        userId: ben.id,
        flightNumber: "TP576",
        depIata: "LIS",
        arrIata: "FRA",
        depLat: 38.7742,
        depLon: -9.1342,
        arrLat: 50.0379,
        arrLon: 8.5622,
        departureTime: new Date("2025-05-08T18:00:00.000Z"),
        depTimezone: "Europe/Lisbon",
      },
    });
    const annas = await tp576(anna.id, pair.full.trip.id);
    await propagateWrite(prisma, anna.id, "flight", annas.id);
    const joined = await prisma.flight.findUniqueOrThrow({ where: { id: unfiled.id } });
    expect(joined.tripId).toBe(pair.memberTrip.id);

    await request(app)
      .delete(`/api/v1/trips/${pair.memberTrip.id}`)
      .set("Cookie", ben.cookie)
      .expect(204);

    const kept = await prisma.flight.findUniqueOrThrow({ where: { id: unfiled.id } });
    expect(kept.tripId).toBeNull();
    expect(kept.shareKey).toBeNull();
  });

  /** Anna deletes her TP576; Ben receives the `deleted` notice that offers "delete yours too". */
  async function annaDeletes(annasId: string) {
    await prisma.$transaction(async (tx) => {
      const snapshot = await shareSnapshot(tx, "flight", annasId);
      await tx.flight.delete({ where: { id: annasId } });
      await propagateDelete(tx, anna.id, snapshot);
    });
    return prisma.shareNotice.findFirstOrThrow({
      where: { userId: ben.id, kind: "deleted", entityType: "flight" },
    });
  }

  it("replays the incident: 'delete yours too' on a flight an old-version accept moved in keeps it, back on its own trip", async () => {
    const { other, bens, annas } = await bensFlightMovedInByOldVersion();
    const deleted = await annaDeletes(annas.id);

    const result = await deleteOwnCopy(ben.id, deleted.id);

    expect(result).toMatchObject({ deleted: false, kept: true, entryId: bens.id });
    const kept = await prisma.flight.findUniqueOrThrow({ where: { id: bens.id } });
    expect(kept.tripId).toBe(other.id);
    expect(kept.shareKey).toBeNull();
    expect(kept.seatNumber).toBe("BEN-SEAT");
    const done = await prisma.shareNotice.findUniqueOrThrow({ where: { id: deleted.id } });
    expect(done.undoneAt).not.toBeNull();
  });

  it("'delete yours too' keeps an unfiled own flight that was joined, and unlinks it", async () => {
    const pair = await sharedPair(anna, ben);
    const unfiled = await tp576Unfiled(ben.id);
    const annas = await tp576(anna.id, pair.full.trip.id);
    await propagateWrite(prisma, anna.id, "flight", annas.id);
    const deleted = await annaDeletes(annas.id);

    await deleteOwnCopy(ben.id, deleted.id);

    const kept = await prisma.flight.findUniqueOrThrow({ where: { id: unfiled.id } });
    expect(kept.shareKey).toBeNull();
  });

  it("'delete yours too' still deletes a copy the share created", async () => {
    const { memberTrip, other, bens, annas } = await bensFlightOnOtherTrip();
    const copy = await prisma.flight.findFirstOrThrow({
      where: { userId: ben.id, tripId: memberTrip.id, flightNumber: "TP576" },
    });
    const deleted = await annaDeletes(annas.id);

    expect(await deleteOwnCopy(ben.id, deleted.id)).toEqual({ deleted: true });

    expect(await prisma.flight.findUnique({ where: { id: copy.id } })).toBeNull();
    const own = await prisma.flight.findUniqueOrThrow({ where: { id: bens.id } });
    expect(own.tripId).toBe(other.id);
  });

  it("tells Ben the copy is possibly a duplicate of his flight on another trip", async () => {
    const { other, bens } = await bensFlightOnOtherTrip();
    const after = (await createdNotice()).after as Record<string, unknown>;
    expect(after.possibleDuplicate).toEqual({
      entryId: bens.id,
      tripId: other.id,
      tripName: "Lissabon allein",
    });
  });

  it("linking a possible duplicate leaves one keyed row, Ben's own, and a delete of the shared trip sends it back", async () => {
    const { memberTrip, other, bens, annas } = await bensFlightOnOtherTrip();
    const notice = await createdNotice();
    const key = (await prisma.flight.findUniqueOrThrow({ where: { id: annas.id } })).shareKey;

    expect(await resolveDuplicate(ben.id, notice.id, "link")).toEqual({
      resolved: "linked",
      entryId: bens.id,
    });

    const benTp576 = await prisma.flight.findMany({
      where: { userId: ben.id, flightNumber: "TP576" },
    });
    expect(benTp576.map((f) => f.id)).toEqual([bens.id]);
    expect(benTp576[0]).toMatchObject({ tripId: memberTrip.id, shareKey: key });
    await expect(resolveDuplicate(ben.id, notice.id, "keep")).rejects.toMatchObject({
      statusCode: 409,
    });

    await request(app)
      .delete(`/api/v1/trips/${memberTrip.id}`)
      .set("Cookie", ben.cookie)
      .expect(204);
    const back = await prisma.flight.findUniqueOrThrow({ where: { id: bens.id } });
    expect(back).toMatchObject({ tripId: other.id, shareKey: null });
  });

  it("keeping a possible duplicate keeps both rows and records the answer", async () => {
    const { bens } = await bensFlightOnOtherTrip();
    const notice = await createdNotice();

    await request(app)
      .post(`/api/v1/sharing/notices/${notice.id}/duplicate`)
      .set("Cookie", ben.cookie)
      .send({ choice: "keep" })
      .expect(200);

    expect(await prisma.flight.count({ where: { userId: ben.id, flightNumber: "TP576" } })).toBe(2);
    expect(await prisma.flight.findUniqueOrThrow({ where: { id: bens.id } })).toMatchObject({
      shareKey: null,
    });
    const after = (await prisma.shareNotice.findUniqueOrThrow({ where: { id: notice.id } }))
      .after as { possibleDuplicate: { resolved: string } };
    expect(after.possibleDuplicate.resolved).toBe("kept");
  });

  it("'delete yours too' keeps an unfiled crossing Ben logged after the group existed and a later share joined", async () => {
    const carl = await makeAccount("carl-move");
    const annasTrip = await prisma.trip.create({ data: { userId: anna.id, name: "Fjorde" } });
    const annas = await crossingFor(anna.id, annasTrip.id);
    await shareTrip(anna.id, annasTrip.id, (await linkWithConsent(anna, carl)).id);
    const bens = await prisma.ferryJourney.update({
      where: { id: (await crossingFor(ben.id, annasTrip.id)).id },
      data: { tripId: null, userId: ben.id },
    });
    await linkWithConsent(carl, ben);
    await shareTrip(anna.id, annasTrip.id, (await linkWithConsent(anna, ben)).id);
    expect(
      (await prisma.ferryJourney.findUniqueOrThrow({ where: { id: bens.id } })).shareKey
    ).not.toBeNull();

    await prisma.$transaction(async (tx) => {
      const snapshot = await shareSnapshot(tx, "ferry", annas.id);
      await tx.ferryJourney.delete({ where: { id: annas.id } });
      await propagateDelete(tx, anna.id, snapshot);
    });
    const deleted = await prisma.shareNotice.findFirstOrThrow({
      where: { userId: ben.id, kind: "deleted", entityType: "ferry" },
    });
    expect(await deleteOwnCopy(ben.id, deleted.id)).toMatchObject({ deleted: false, kept: true });
    expect(await prisma.ferryJourney.findUniqueOrThrow({ where: { id: bens.id } })).toMatchObject({
      shareKey: null,
    });
  });
});
