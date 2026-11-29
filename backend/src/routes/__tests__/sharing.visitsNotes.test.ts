import { afterAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { propagateWrite, shareSnapshot } from "../../services/sharing/propagate";
import { resyncLinkedTrip } from "../../services/sharing/resyncMissing";
import { resolveDuplicate } from "../../services/sharing/duplicateNotice";
import { betterNote, settlePlan } from "../../services/sharing/linkResolve";
import { withoutEntity } from "../../services/sharing/federation/outbox";
import { setShareChangesMode } from "../../services/sharing/pending/mode";
import { shareTrip } from "../../services/sharing/shareTrip";
import {
  linkWithConsent,
  makeAccount,
  sharedPair,
  wipeShareTestAccounts,
  type TestAccount,
} from "./sharingFixtures";

/**
 * Owner, 2026-11-29: "wenn ich mit jemandem die Reise teile, dann war er ja Teil der Reise". A
 * place visit on a shared trip reaches the other members (its place matched in their own
 * catalogue), an entry's note is a shared fact on every type, and each account can switch places
 * off per sharing person. The trip journal stays private.
 */
describe("sharing — place visits, entry notes and the per-person switches", () => {
  jest.setTimeout(60_000);
  let anna: TestAccount;
  let ben: TestAccount;

  beforeEach(async () => {
    await wipeShareTestAccounts();
    anna = await makeAccount("anna-visits");
    ben = await makeAccount("ben-visits");
  });
  afterAll(async () => {
    await wipeShareTestAccounts();
    await prisma.$disconnect();
  });

  const belem = (userId: string, name = "Torre de Belém", lat = 38.6916, lon = -9.216) =>
    prisma.place.create({
      data: { userId, name, category: "sight", lat, lon, city: "Lisboa", country: "Portugal" },
    });

  async function annasVisit(tripId: string, extra: Record<string, unknown> = {}) {
    const place = await belem(anna.id);
    const visit = await prisma.placeVisit.create({
      data: {
        userId: anna.id,
        placeId: place.id,
        tripId,
        visitedAt: new Date("2025-05-03T10:00:00.000Z"),
        visitedAtUtc: new Date("2025-05-03T09:00:00.000Z"),
        visitedZone: "Europe/Lisbon",
        notes: "Queue at the side door is shorter",
        rating: 5,
        purpose: "private",
        purposeKey: "builtin:private_other",
        ...extra,
      },
    });
    await propagateWrite(prisma, anna.id, "placeVisit", visit.id);
    return { place, visit };
  }

  const bensVisits = () =>
    prisma.placeVisit.findMany({ where: { userId: ben.id }, include: { place: true } });

  it("copies a visit on the shared trip to the member, with its note and purpose but not the rating", async () => {
    const pair = await sharedPair(anna, ben);
    await annasVisit(pair.full.trip.id);
    const [copy, ...more] = await bensVisits();
    expect(more).toEqual([]);
    expect(copy.tripId).toBe(pair.memberTrip.id);
    expect(copy.notes).toBe("Queue at the side door is shorter");
    expect(copy.purposeKey).toBe("builtin:private_other");
    expect(copy.visitedAtUtc?.toISOString()).toBe("2025-05-03T09:00:00.000Z");
    expect(copy.rating).toBeNull();
    // No place of Ben's matched: one is made for him from the shared facts.
    expect(copy.place).toMatchObject({ userId: ben.id, name: "Torre de Belém", category: "sight" });
  });

  it("matches the member's own place within 300 m by name and never renames it", async () => {
    const pair = await sharedPair(anna, ben);
    // Ben's pin sits ~150 m away and carries the Portuguese name in lower case.
    const own = await prisma.place.create({
      data: {
        userId: ben.id,
        name: "Belém Tower",
        localName: "torre de belém",
        category: "monument",
        lat: 38.6929,
        lon: -9.2161,
      },
    });
    await annasVisit(pair.full.trip.id);
    const [copy] = await bensVisits();
    expect(copy.placeId).toBe(own.id);
    expect(copy.place.name).toBe("Belém Tower");
    expect(await prisma.place.count({ where: { userId: ben.id } })).toBe(1);
  });

  it("does not take a same-named place farther than 300 m away", async () => {
    const pair = await sharedPair(anna, ben);
    await belem(ben.id, "Torre de Belém", 38.7, -9.216); // ~930 m north
    await annasVisit(pair.full.trip.id);
    expect(await prisma.place.count({ where: { userId: ben.id } })).toBe(2);
  });

  it("sends a custom purpose as its kind alone: the detail names Anna's own catalogue row", async () => {
    const pair = await sharedPair(anna, ben);
    const own = await prisma.customPurpose.create({
      data: { userId: anna.id, name: "Klettern", kind: "private", color: "#336699", icon: "star" },
    });
    await annasVisit(pair.full.trip.id, { purposeKey: `custom:${own.id}` });
    const [copy] = await bensVisits();
    expect(copy.purpose).toBe("private");
    expect(copy.purposeKey).toBeNull();
  });

  it("withholds visits when the member switched places off for the sharer, and the resync counts them", async () => {
    const pair = await sharedPair(anna, ben);
    const off = await request(app)
      .put(`/api/v1/sharing/type-prefs/local/${anna.id}`)
      .set("Cookie", ben.cookie)
      .send({ places: false });
    expect(off.status).toBe(200);
    expect(off.body.data).toEqual({ places: false, documents: true });
    await annasVisit(pair.full.trip.id);
    expect(await bensVisits()).toEqual([]);
    const resync = await resyncLinkedTrip(ben.id, pair.memberTrip.id);
    expect(resync.copied).toBe(0);
    expect(resync.withheld).toBeGreaterThanOrEqual(1);
    // Switched on again: the next resync brings the visit.
    await request(app)
      .put(`/api/v1/sharing/type-prefs/local/${anna.id}`)
      .set("Cookie", ben.cookie)
      .send({ places: true })
      .expect(200);
    const again = await resyncLinkedTrip(ben.id, pair.memberTrip.id);
    expect(again.copied).toBeGreaterThanOrEqual(1);
    expect(await bensVisits()).toHaveLength(1);
  });

  it("answers the switches as both on for a new connection and 404 for a stranger", async () => {
    await sharedPair(anna, ben);
    const read = await request(app)
      .get(`/api/v1/sharing/type-prefs/local/${anna.id}`)
      .set("Cookie", ben.cookie);
    expect(read.body.data).toEqual({ places: true, documents: true });
    const stranger = await makeAccount("carla-visits");
    await request(app)
      .get(`/api/v1/sharing/type-prefs/local/${stranger.id}`)
      .set("Cookie", ben.cookie)
      .expect(404);
  });

  it("keys a visit the shared trip already held and brings it over on the next resync", async () => {
    const pair = await sharedPair(anna, ben);
    // Written before visits were shared: unkeyed, never propagated.
    const place = await belem(anna.id);
    const old = await prisma.placeVisit.create({
      data: { userId: anna.id, placeId: place.id, tripId: pair.full.trip.id, notes: "old" },
    });
    await resyncLinkedTrip(anna.id, pair.full.trip.id);
    const keyed = await prisma.placeVisit.findUniqueOrThrow({ where: { id: old.id } });
    expect(keyed.shareKey).not.toBeNull();
    const [copy] = await bensVisits();
    expect(copy?.shareKey).toBe(keyed.shareKey);
  });

  it("carries a changed entry note to the member's copy", async () => {
    const pair = await sharedPair(anna, ben);
    const flight = pair.full.flight;
    const before = await shareSnapshot(prisma, "flight", flight.id);
    await prisma.flight.update({
      where: { id: flight.id },
      data: { notes: "Gate changed to 14" },
    });
    await propagateWrite(prisma, anna.id, "flight", flight.id, before);
    const copy = await prisma.flight.findFirstOrThrow({
      where: { userId: ben.id, shareKey: { not: null } },
    });
    expect(copy.notes).toBe("Gate changed to 14");
  });

  it("never carries the trip journal or the trip's own notes", async () => {
    const pair = await sharedPair(anna, ben);
    await prisma.tripJournalEntry.create({
      data: { tripId: pair.full.trip.id, date: new Date("2025-05-02T00:00:00Z"), body: "DIARY" },
    });
    await prisma.trip.update({ where: { id: pair.full.trip.id }, data: { notes: "DIARY-NOTE" } });
    await resyncLinkedTrip(anna.id, pair.full.trip.id);
    const bens = await prisma.trip.findUniqueOrThrow({
      where: { id: pair.memberTrip.id },
      include: { journalEntries: true },
    });
    expect(bens.journalEntries).toEqual([]);
    expect(bens.notes).not.toBe("DIARY-NOTE");
  });

  const flightData = {
    flightNumber: "TP576",
    depIata: "LIS",
    arrIata: "FRA",
    depLat: 38.7742,
    depLon: -9.1342,
    arrLat: 50.0379,
    arrLon: 8.5622,
    departureTime: new Date("2025-05-08T18:00:00.000Z"),
    depTimezone: "Europe/Lisbon",
  };

  /** Ben's TP576 on another trip, Anna's on the shared one: Ben gets a copy and a duplicate notice. */
  async function duplicateSetup() {
    const pair = await sharedPair(anna, ben);
    const other = await prisma.trip.create({ data: { userId: ben.id, name: "Lissabon allein" } });
    const bens = await prisma.flight.create({
      data: { ...flightData, userId: ben.id, tripId: other.id },
    });
    const annas = await prisma.flight.create({
      data: { ...flightData, userId: anna.id, tripId: pair.full.trip.id },
    });
    await propagateWrite(prisma, anna.id, "flight", annas.id);
    const notice = await prisma.shareNotice.findFirstOrThrow({
      where: { userId: ben.id, kind: "created", entityType: "flight" },
    });
    return { pair, bens, annas, notice };
  }

  it("links a possible duplicate with what Ben saw, and Anna's later change follows in auto mode", async () => {
    const { bens, annas, notice } = await duplicateSetup();
    // Anna's flight was cancelled after the notice; Ben's copy still reads the notice's day.
    await prisma.flight.update({ where: { id: annas.id }, data: { status: "cancelled" } });
    await resolveDuplicate(ben.id, notice.id, "link");
    const linked = await prisma.flight.findUniqueOrThrow({ where: { id: bens.id } });
    expect(linked.status).toBe("cancelled");
  });

  it("holds a change made after the notice for confirmation instead of writing it on link", async () => {
    const { bens, annas, notice } = await duplicateSetup();
    await setShareChangesMode(ben.id, "confirm");
    await prisma.flight.update({ where: { id: annas.id }, data: { status: "cancelled" } });
    await resolveDuplicate(ben.id, notice.id, "link");
    const linked = await prisma.flight.findUniqueOrThrow({ where: { id: bens.id } });
    expect(linked.status).not.toBe("cancelled");
    const held = await prisma.sharePendingChange.findFirstOrThrow({
      where: { entityType: "flight", item: { userId: ben.id } },
    });
    expect(held.after).toMatchObject({ status: "cancelled" });
  });

  it("never takes a third member's row as the sender's entry on link", async () => {
    const { pair, bens, annas, notice } = await duplicateSetup();
    const carla = await makeAccount("carla-dup");
    const companion = await linkWithConsent(anna, carla);
    // Every member of the group says yes to Carla, and she to them.
    for (const [requesterId, targetId] of [
      [ben.id, carla.id],
      [carla.id, ben.id],
      [carla.id, anna.id],
    ])
      await prisma.shareConsent.create({
        data: { requesterId, targetId, status: "accepted", decidedAt: new Date() },
      });
    await shareTrip(anna.id, pair.full.trip.id, companion.id);
    const key = (await prisma.flight.findUniqueOrThrow({ where: { id: annas.id } })).shareKey;
    // Only Carla's copy says cancelled, and the sender's own row is gone: nothing verifies it.
    await prisma.flight.updateMany({
      where: { userId: carla.id, shareKey: key },
      data: { status: "cancelled" },
    });
    await prisma.flight.delete({ where: { id: annas.id } });
    await resolveDuplicate(ben.id, notice.id, "link");
    const linked = await prisma.flight.findUniqueOrThrow({ where: { id: bens.id } });
    expect(linked.status).not.toBe("cancelled");
  });
});

describe("the wire to a server from before place visits", () => {
  it("drops an entry-create of a place visit and the visits of an entries list", () => {
    expect(withoutEntity({ entry: { entity: "placeVisit", shareKey: "k" } }, "placeVisit")).toBe(
      null
    );
    expect(
      withoutEntity({ entries: [{ entity: "placeVisit" }, { entity: "flight" }] }, "placeVisit")
    ).toEqual({ entries: [{ entity: "flight" }] });
  });
});

describe("the note quality rule", () => {
  it("lets the longer note that holds the shorter one win, either way round", () => {
    expect(betterNote("Gate 14", "Gate 14, boarding 18:20")).toBe("there");
    expect(betterNote("  gate 14,  boarding 18:20 ", "Gate 14")).toBe("here");
  });

  it("calls two notes with different content a conflict", () => {
    expect(betterNote("Window seat was cold", "Great crew")).toBeNull();
  });

  it("never lets a shorter note overwrite a longer one in `best`, and keeps both on a conflict", () => {
    const longer = { notes: "Gate 14, boarding 18:20" };
    const shorter = { notes: "Gate 14" };
    expect(settlePlan("flight", ["notes"], longer, shorter, "best")).toEqual({
      mine: ["notes"],
      theirs: [],
    });
    expect(settlePlan("flight", ["notes"], shorter, longer, "best")).toEqual({
      mine: [],
      theirs: ["notes"],
    });
    expect(
      settlePlan("flight", ["notes"], { notes: "Cold seat" }, { notes: "Great crew" }, "best")
    ).toEqual({ mine: [], theirs: [] });
  });
});
