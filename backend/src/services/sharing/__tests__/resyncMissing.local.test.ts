/**
 * "Fehlende Einträge nachholen" on one server (rc.52): a keyed entry of a linked trip whose copy
 * is missing in the other account is copied again, exactly once, and an unpaired twin is proposed
 * for linking instead of copied. On 2026-11-28 a real account held keyed stops, stays and rail legs
 * with no copy on the other side and nothing could repair them.
 */
import { afterAll, beforeEach, describe, expect, it } from "@jest/globals";

import { prisma } from "../../../db";
import {
  makeAccount,
  sharedPair,
  wipeShareTestAccounts,
  type TestAccount,
} from "../../../routes/__tests__/sharingFixtures";
import { resolveDuplicate } from "../duplicateNotice";
import { setShareChangesMode } from "../pending/mode";
import { resyncLinkedTrip } from "../resyncMissing";

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describe("resync of a linked trip on one server", () => {
  let anna: TestAccount;
  let ben: TestAccount;

  beforeEach(async () => {
    await wipeShareTestAccounts();
    anna = await makeAccount("anna-resync");
    ben = await makeAccount("ben-resync");
  });
  afterAll(async () => {
    await wipeShareTestAccounts();
    await prisma.$disconnect();
  });

  it("re-creates a missing keyed rail, stay and stop exactly once; a second resync is a no-op", async () => {
    const { full, memberTrip } = await sharedPair(anna, ben);
    // Ben's copies of three entries are gone (as on the other side of a link that skipped them).
    const stopKey = (await prisma.tripStop.findFirstOrThrow({ where: { tripId: full.trip.id } }))
      .shareKey;
    await prisma.railJourney.deleteMany({ where: { tripId: memberTrip.id } });
    await prisma.lodgingStay.deleteMany({ where: { tripId: memberTrip.id } });
    await prisma.tripStop.deleteMany({ where: { tripId: memberTrip.id, shareKey: stopKey } });
    const counts = async () => ({
      rail: await prisma.railJourney.count({ where: { tripId: memberTrip.id } }),
      stays: await prisma.lodgingStay.count({ where: { tripId: memberTrip.id } }),
      stops: await prisma.tripStop.count({ where: { tripId: memberTrip.id } }),
    });
    expect(await counts()).toEqual({ rail: 0, stays: 0, stops: 1 });

    const first = await resyncLinkedTrip(anna.id, full.trip.id);
    expect(first).toMatchObject({ copied: 3, proposed: 0, remote: [] });
    expect(await counts()).toEqual({ rail: 1, stays: 1, stops: 2 });

    // From either side again: nothing is missing, nothing is doubled.
    expect(await resyncLinkedTrip(anna.id, full.trip.id)).toMatchObject({ copied: 0 });
    expect(await resyncLinkedTrip(ben.id, memberTrip.id)).toMatchObject({ copied: 0 });
    expect(await counts()).toEqual({ rail: 1, stays: 1, stops: 2 });
  });

  it("an unpaired twin stay is proposed for linking, not copied", async () => {
    const { full, memberTrip } = await sharedPair(anna, ben);
    // Ben's copy of the stay was replaced by his own entry of it, under no key.
    await prisma.lodgingStay.deleteMany({ where: { tripId: memberTrip.id } });
    const house = await prisma.lodging.create({
      data: { userId: ben.id, name: "Hotel Avenida Palace", city: "Lisboa", country: "PT" },
    });
    const own = await prisma.lodgingStay.create({
      data: {
        userId: ben.id,
        tripId: memberTrip.id,
        lodgingId: house.id,
        checkIn: day("2025-05-01"),
        checkOut: day("2025-05-04"),
        checkInDate: day("2025-05-01"),
        checkOutDate: day("2025-05-04"),
        stayZone: "Europe/Lisbon",
      },
    });

    const result = await resyncLinkedTrip(anna.id, full.trip.id);
    expect(result).toMatchObject({ copied: 0, proposed: 1 });
    expect(await prisma.lodgingStay.count({ where: { tripId: memberTrip.id } })).toBe(1);
    const notice = await prisma.shareNotice.findFirstOrThrow({
      where: { userId: ben.id, kind: "created", entityType: "lodgingStay" },
    });
    expect(notice.after).toMatchObject({ possibleDuplicate: { entryId: own.id, twin: true } });
    // Asked once: a second resync proposes nothing new.
    expect(await resyncLinkedTrip(anna.id, full.trip.id)).toMatchObject({ proposed: 0 });

    await resolveDuplicate(ben.id, notice.id, "link");
    const annasKey = (await prisma.lodgingStay.findUniqueOrThrow({ where: { id: full.stay.id } }))
      .shareKey;
    expect((await prisma.lodgingStay.findUniqueOrThrow({ where: { id: own.id } })).shareKey).toBe(
      annasKey
    );
    expect(await resyncLinkedTrip(anna.id, full.trip.id)).toMatchObject({
      copied: 0,
      proposed: 0,
    });
  });

  it("keeping both copies the twin from the stored entry", async () => {
    const { full, memberTrip } = await sharedPair(anna, ben);
    await prisma.lodgingStay.deleteMany({ where: { tripId: memberTrip.id } });
    const house = await prisma.lodging.create({
      data: { userId: ben.id, name: "Hotel Avenida Palace", city: "Lisboa", country: "PT" },
    });
    await prisma.lodgingStay.create({
      data: {
        userId: ben.id,
        tripId: memberTrip.id,
        lodgingId: house.id,
        checkIn: day("2025-05-01"),
        checkOut: day("2025-05-04"),
        checkInDate: day("2025-05-01"),
        checkOutDate: day("2025-05-04"),
        stayZone: "Europe/Lisbon",
      },
    });
    await resyncLinkedTrip(anna.id, full.trip.id);
    const notice = await prisma.shareNotice.findFirstOrThrow({
      where: { userId: ben.id, kind: "created", entityType: "lodgingStay" },
    });
    const kept = await resolveDuplicate(ben.id, notice.id, "keep");
    expect(kept.resolved).toBe("kept");
    const annasKey = (await prisma.lodgingStay.findUniqueOrThrow({ where: { id: full.stay.id } }))
      .shareKey;
    const stays = await prisma.lodgingStay.findMany({ where: { tripId: memberTrip.id } });
    expect(stays.map((s) => s.shareKey).sort()).toEqual([annasKey, null].sort());
  });

  it("a third member's entry is not resent to someone its author never shared with", async () => {
    const { full, memberTrip, groupId } = await sharedPair(anna, ben);
    const carl = await makeAccount("carl-resync");
    const carlsTrip = await prisma.trip.create({
      data: { userId: carl.id, name: "Lissabon", shareGroupId: groupId },
    });
    // Carl's entry reached Anna (his consent reaches her), never Ben: Anna holds the copy.
    await prisma.shareConsent.create({
      data: { requesterId: carl.id, targetId: anna.id, status: "accepted", decidedAt: new Date() },
    });
    const key = "6f1c2a8e-9a4b-4c1d-8e2f-3a4b5c6d7e8f";
    await prisma.busJourney.create({
      data: {
        userId: anna.id,
        tripId: full.trip.id,
        shareKey: key,
        depStationName: "Lisboa",
        depLat: 38.7,
        depLon: -9.1,
        arrLat: 38.8,
        arrLon: -9.4,
        arrStationName: "Sintra",
        departureTime: new Date("2025-05-05T09:00:00Z"),
      },
    });
    await prisma.tripShareEntryAuthor.create({
      data: { groupId, shareKey: key, authorRef: `local:${carl.id}` },
    });

    const result = await resyncLinkedTrip(anna.id, full.trip.id);
    // The data first: Ben never receives it. Then the count that says so.
    expect(await prisma.busJourney.count({ where: { tripId: memberTrip.id } })).toBe(0);
    expect(result.withheld).toBeGreaterThanOrEqual(1);
    // Carl's own trip does get it: he brought it in.
    expect(await prisma.busJourney.count({ where: { tripId: carlsTrip.id, shareKey: key } })).toBe(
      1
    );

    // Once Carl's consent reaches Ben, the same resync delivers it, named as Carl's.
    await prisma.shareConsent.create({
      data: { requesterId: carl.id, targetId: ben.id, status: "accepted", decidedAt: new Date() },
    });
    await resyncLinkedTrip(anna.id, full.trip.id);
    expect(await prisma.busJourney.count({ where: { tripId: memberTrip.id } })).toBe(1);
    const notice = await prisma.shareNotice.findFirstOrThrow({
      where: { userId: ben.id, entityType: "bus", entityKey: key },
    });
    expect(notice.actorId).toBe(carl.id);
  });

  it("an entry with no recorded author is withheld (fail closed)", async () => {
    const { full, memberTrip } = await sharedPair(anna, ben);
    await prisma.busJourney.create({
      data: {
        userId: anna.id,
        tripId: full.trip.id,
        shareKey: "0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e",
        depStationName: "Lisboa",
        depLat: 38.7,
        depLon: -9.1,
        arrLat: 38.8,
        arrLon: -9.4,
        arrStationName: "Cascais",
        departureTime: new Date("2025-05-06T09:00:00Z"),
      },
    });
    const result = await resyncLinkedTrip(anna.id, full.trip.id);
    expect(await prisma.busJourney.count({ where: { tripId: memberTrip.id } })).toBe(0);
    expect(result.withheld).toBe(1);
  });

  it("a twin merge onto a key another entry of the trip already holds is refused", async () => {
    const { full, memberTrip, groupId } = await sharedPair(anna, ben);
    await prisma.lodgingStay.deleteMany({ where: { tripId: memberTrip.id } });
    const house = await prisma.lodging.create({
      data: { userId: ben.id, name: "Hotel Avenida Palace", city: "Lisboa", country: "PT" },
    });
    const own = await prisma.lodgingStay.create({
      data: {
        userId: ben.id,
        tripId: memberTrip.id,
        lodgingId: house.id,
        checkIn: day("2025-05-01"),
        checkOut: day("2025-05-04"),
        checkInDate: day("2025-05-01"),
        checkOutDate: day("2025-05-04"),
        stayZone: "Europe/Lisbon",
      },
    });
    await resyncLinkedTrip(anna.id, full.trip.id);
    const notice = await prisma.shareNotice.findFirstOrThrow({
      where: { userId: ben.id, kind: "created", entityType: "lodgingStay" },
    });
    // A different stay of the group holds the proposed key (a peer could have chosen it).
    const carl = await makeAccount("carl-twin");
    const carlsTrip = await prisma.trip.create({
      data: { userId: carl.id, name: "Lissabon", shareGroupId: groupId },
    });
    const other = await prisma.lodging.create({
      // A lookalike of the source (same house, same nights): only the record can tell them apart.
      data: { userId: carl.id, name: "Hotel Avenida Palace", city: "Lisboa", country: "PT" },
    });
    await prisma.lodgingStay.create({
      data: {
        userId: carl.id,
        tripId: carlsTrip.id,
        lodgingId: other.id,
        checkIn: day("2025-05-01"),
        checkOut: day("2025-05-04"),
        checkInDate: day("2025-05-01"),
        checkOutDate: day("2025-05-04"),
        stayZone: "Europe/Lisbon",
        shareKey: notice.entityKey,
      },
    });
    // The record says that key is Carl's entry, not the sender's: the stored source cannot vouch.
    await prisma.tripShareEntryAuthor.updateMany({
      where: { groupId, shareKey: notice.entityKey as string },
      data: { authorRef: `local:${carl.id}` },
    });
    await expect(resolveDuplicate(ben.id, notice.id, "link")).rejects.toMatchObject({
      code: "SHARE_TWIN_KEY_TAKEN",
    });
    expect((await prisma.lodgingStay.findUniqueOrThrow({ where: { id: own.id } })).shareKey).toBe(
      null
    );
  });

  it("a twin whose own entry changed since the proposal is not merged", async () => {
    const { full, memberTrip } = await sharedPair(anna, ben);
    await prisma.lodgingStay.deleteMany({ where: { tripId: memberTrip.id } });
    const house = await prisma.lodging.create({
      data: { userId: ben.id, name: "Hotel Avenida Palace", city: "Lisboa", country: "PT" },
    });
    const own = await prisma.lodgingStay.create({
      data: {
        userId: ben.id,
        tripId: memberTrip.id,
        lodgingId: house.id,
        checkIn: day("2025-05-01"),
        checkOut: day("2025-05-04"),
        checkInDate: day("2025-05-01"),
        checkOutDate: day("2025-05-04"),
        stayZone: "Europe/Lisbon",
      },
    });
    await resyncLinkedTrip(anna.id, full.trip.id);
    const notice = await prisma.shareNotice.findFirstOrThrow({
      where: { userId: ben.id, kind: "created", entityType: "lodgingStay" },
    });
    // Ben moves his stay to another month: no longer the entry the proposal named.
    await prisma.lodgingStay.update({
      where: { id: own.id },
      data: {
        checkIn: day("2025-09-10"),
        checkOut: day("2025-09-12"),
        checkInDate: day("2025-09-10"),
        checkOutDate: day("2025-09-12"),
      },
    });
    await expect(resolveDuplicate(ben.id, notice.id, "link")).rejects.toMatchObject({
      code: "SHARE_UNDO_UNAVAILABLE",
    });
    expect((await prisma.lodgingStay.findUniqueOrThrow({ where: { id: own.id } })).shareKey).toBe(
      null
    );
  });
  it("a resync the OTHER member starts holds the missing entry as a pending create in confirm mode", async () => {
    const { full, memberTrip } = await sharedPair(anna, ben);
    await prisma.railJourney.deleteMany({ where: { tripId: memberTrip.id } });
    await setShareChangesMode(ben.id, "confirm");

    const result = await resyncLinkedTrip(anna.id, full.trip.id);
    expect(result).toMatchObject({ copied: 0, held: 1 });
    expect(await prisma.railJourney.count({ where: { tripId: memberTrip.id } })).toBe(0);
    const pending = await prisma.sharePendingChange.findMany({
      where: { item: { userId: ben.id } },
    });
    expect(pending).toEqual([expect.objectContaining({ kind: "create", entityType: "rail" })]);
    // A second resync holds nothing twice.
    await resyncLinkedTrip(anna.id, full.trip.id);
    expect(await prisma.sharePendingChange.count({ where: { item: { userId: ben.id } } })).toBe(1);
  });

  it("a resync the receiver starts on their own trip applies directly, even in confirm mode", async () => {
    const { memberTrip } = await sharedPair(anna, ben);
    await prisma.railJourney.deleteMany({ where: { tripId: memberTrip.id } });
    await setShareChangesMode(ben.id, "confirm");

    const result = await resyncLinkedTrip(ben.id, memberTrip.id);
    expect(result).toMatchObject({ copied: 1, held: 0 });
    expect(await prisma.railJourney.count({ where: { tripId: memberTrip.id } })).toBe(1);
    expect(await prisma.sharePendingChange.count({ where: { item: { userId: ben.id } } })).toBe(0);
  });
  it("a create held for the receiver is settled when they resync themselves: one copy, nothing left to confirm", async () => {
    const { full, memberTrip } = await sharedPair(anna, ben);
    await prisma.railJourney.deleteMany({ where: { tripId: memberTrip.id } });
    await setShareChangesMode(ben.id, "confirm");
    await resyncLinkedTrip(anna.id, full.trip.id);
    expect(await prisma.sharePendingChange.count({ where: { item: { userId: ben.id } } })).toBe(1);

    expect(await resyncLinkedTrip(ben.id, memberTrip.id)).toMatchObject({ copied: 1 });
    expect(await prisma.railJourney.count({ where: { tripId: memberTrip.id } })).toBe(1);
    expect(await prisma.sharePendingChange.count({ where: { item: { userId: ben.id } } })).toBe(0);
  });
});
