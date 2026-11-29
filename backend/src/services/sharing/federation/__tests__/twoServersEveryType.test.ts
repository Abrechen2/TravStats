/**
 * Every shareable type crosses servers (rc.52, linked trips): an entry of each type put into a
 * shared trip on A after the trip is linked reaches Ben's trip on B, with its share key. Before
 * this suite nothing checked the federated path type by type — a type the wire, the adapter or the
 * receive path drops would have stayed as invisible as the stops of the 2026-11-28 report.
 */
import { makeFullTrip } from "../../../../routes/__tests__/sharingFixtures";
import { SHARE_ENTITIES, SHARE_TYPES, type ShareEntity } from "../../shareTypes";
import { keyedDelegate } from "../../keyOps";
import { offerAndAccept, pairAcross } from "./sharedTripFixtures";
import { servers, user, useTwoServers, type Server } from "./twoServerHarness";

useTwoServers();
let a: Server;
let b: Server;
beforeAll(() => {
  ({ a, b } = servers);
});

const ride = (userId: string, tripId: string) => ({
  userId,
  tripId,
  depStationName: "Kiel",
  depLat: 54.3167,
  depLon: 10.1394,
  arrStationName: "Göteborg",
  arrLat: 57.6995,
  arrLon: 11.9364,
  departureTime: new Date("2025-05-06T16:45:00Z"),
  depTimezone: "Europe/Berlin",
  arrTimezone: "Europe/Stockholm",
});

it("an entry of every shareable type created in a linked trip arrives on the other server", async () => {
  const anna = await user(a, "Anna");
  const ben = await user(b, "Ben");
  const remote = await pairAcross(a, anna, b, ben);
  const shared = await a.prisma.trip.create({ data: { userId: anna, name: "Lissabon" } });
  const benTrip = await offerAndAccept(a, anna, shared.id, remote.id, b, ben);
  // A tour reaches only someone who can see tours (`copyInto`): Ben has the domain on.
  await b.prisma.userSettings.create({
    data: { userId: ben, enabledDomains: ["flight", "lodging", "tour"], data: {} },
  });
  await b.prisma.adminSettings.updateMany({ data: { betaFeaturesEnabled: true } });

  // One of everything, made on another trip and then moved into the shared one.
  const full = await makeFullTrip({ id: anna, username: "anna", cookie: "" });
  await a.prisma.busJourney.create({ data: ride(anna, full.trip.id) });
  await a.prisma.ferryJourney.create({ data: ride(anna, full.trip.id) });
  await a.prisma.tripRoute.create({
    data: { userId: anna, tripId: full.trip.id, name: "Algarve", mode: "car", kind: "roadtrip" },
  });
  await a.prisma.tripRoute.create({
    data: {
      userId: anna,
      tripId: full.trip.id,
      name: "Alfama",
      mode: "foot",
      kind: "tour",
      tourDate: new Date("2025-05-03T00:00:00.000Z"),
    },
  });
  // A place visit (shared since 2026-11-29): its place is matched or made on B.
  const place = await a.prisma.place.create({
    data: { userId: anna, name: "Torre de Belém", category: "sight", lat: 38.6916, lon: -9.216 },
  });
  await a.prisma.placeVisit.create({
    data: {
      userId: anna,
      placeId: place.id,
      tripId: full.trip.id,
      visitedAtUtc: new Date("2025-05-03T09:00:00.000Z"),
      notes: "Side door is quicker",
      rating: 5,
    },
  });
  const moved = new Map<ShareEntity, string[]>();
  // A document waits for confirmation on the receiving side (`twoServersDocuments.test.ts`).
  for (const entity of SHARE_ENTITIES.filter((e) => e !== "document")) {
    const delegate = keyedDelegate(a.prisma as never, entity);
    const where =
      entity === "stop"
        ? { tripId: full.trip.id, routeId: null }
        : entity === "roadtrip" || entity === "tour"
          ? { tripId: full.trip.id, kind: entity }
          : { tripId: full.trip.id };
    const rows = await delegate.findMany({ where, select: { id: true, shareKey: true } });
    moved.set(
      entity,
      rows.map((r) => r.id)
    );
  }
  for (const [entity, ids] of moved) {
    expect({ entity, n: ids.length > 0 }).toEqual({ entity, n: true });
    await a.prisma.$transaction(async (tx) => {
      const before = await a.propagate.shareSnapshots(tx, entity, ids);
      await (
        keyedDelegate(tx as never, entity) as never as {
          updateMany(args: object): Promise<unknown>;
        }
      ).updateMany({ where: { id: { in: ids } }, data: { tripId: shared.id } });
      await a.propagate.propagateWrites(tx, anna, entity, ids, before);
    });
  }
  while ((await a.outbox.runDeliveries()).sent > 0);

  const missing: string[] = [];
  for (const [entity, ids] of moved) {
    const delegate = keyedDelegate(a.prisma as never, entity);
    const keys = (
      await delegate.findMany({ where: { id: { in: ids } }, select: { id: true, shareKey: true } })
    ).map((r) => r.shareKey);
    const there = await keyedDelegate(b.prisma as never, entity).findMany({
      where: { tripId: benTrip, shareKey: { in: keys.filter((k): k is string => !!k) } },
      select: { id: true, shareKey: true },
    });
    if (keys.some((k) => !k) || there.length !== keys.length)
      missing.push(`${entity} (${SHARE_TYPES[entity].table}): ${there.length}/${keys.length}`);
  }
  expect(missing).toEqual([]);
  // The visit arrived with its note, on a place made for Ben, without Anna's rating.
  const visit = await b.prisma.placeVisit.findFirstOrThrow({
    where: { userId: ben, tripId: benTrip },
    include: { place: true },
  });
  expect(visit).toMatchObject({ notes: "Side door is quicker", rating: null });
  expect(visit.place).toMatchObject({ userId: ben, name: "Torre de Belém" });
  // The flight's note is a shared fact too.
  const flight = await b.prisma.flight.findFirstOrThrow({
    where: { userId: ben, tripId: benTrip },
  });
  expect(flight.notes).toBe("PRIVATE flight note");
});

it("a place visit stays on its server when the receiver switched places off for the pairing", async () => {
  const anna = await user(a, "Anna");
  const ben = await user(b, "Ben");
  const remote = await pairAcross(a, anna, b, ben);
  const shared = await a.prisma.trip.create({ data: { userId: anna, name: "Porto" } });
  const benTrip = await offerAndAccept(a, anna, shared.id, remote.id, b, ben);
  const pairing = await b.prisma.remoteShareAccount.findFirstOrThrow({ where: { userId: ben } });
  await b.prisma.shareTypePref.create({
    data: { userId: ben, remoteAccountId: pairing.id, places: false },
  });
  const place = await a.prisma.place.create({
    data: { userId: anna, name: "Livraria Lello", category: "sight", lat: 41.1469, lon: -8.6148 },
  });
  const visit = await a.prisma.placeVisit.create({
    data: { userId: anna, placeId: place.id, tripId: shared.id },
  });
  await a.propagate.propagateWrite(a.prisma, anna, "placeVisit", visit.id);
  while ((await a.outbox.runDeliveries()).sent > 0);
  expect(await b.prisma.placeVisit.count({ where: { userId: ben, tripId: benTrip } })).toBe(0);
});

it("a place visit queued before the sender switched places off does not leave its server", async () => {
  const anna = await user(a, "Anna");
  const ben = await user(b, "Ben");
  const remote = await pairAcross(a, anna, b, ben);
  const shared = await a.prisma.trip.create({ data: { userId: anna, name: "Braga" } });
  const benTrip = await offerAndAccept(a, anna, shared.id, remote.id, b, ben);
  const place = await a.prisma.place.create({
    data: { userId: anna, name: "Bom Jesus", category: "sight", lat: 41.5546, lon: -8.3772 },
  });
  const visit = await a.prisma.placeVisit.create({
    data: { userId: anna, placeId: place.id, tripId: shared.id },
  });
  await a.propagate.propagateWrite(a.prisma, anna, "placeVisit", visit.id);
  // Switched off while the message waits in the outbox (an outage, say).
  await a.prisma.shareTypePref.create({
    data: { userId: anna, remoteAccountId: remote.id, places: false },
  });
  while ((await a.outbox.runDeliveries()).sent > 0);
  expect(await b.prisma.placeVisit.count({ where: { userId: ben, tripId: benTrip } })).toBe(0);
});

it("a change to a place visit is not written once the receiver switched places off", async () => {
  const anna = await user(a, "Anna");
  const ben = await user(b, "Ben");
  const remote = await pairAcross(a, anna, b, ben);
  const shared = await a.prisma.trip.create({ data: { userId: anna, name: "Évora" } });
  const benTrip = await offerAndAccept(a, anna, shared.id, remote.id, b, ben);
  const place = await a.prisma.place.create({
    data: { userId: anna, name: "Capela dos Ossos", category: "sight", lat: 38.5687, lon: -7.9087 },
  });
  const visit = await a.prisma.placeVisit.create({
    data: { userId: anna, placeId: place.id, tripId: shared.id, notes: "first" },
  });
  await a.propagate.propagateWrite(a.prisma, anna, "placeVisit", visit.id);
  while ((await a.outbox.runDeliveries()).sent > 0);
  const copy = await b.prisma.placeVisit.findFirstOrThrow({
    where: { userId: ben, tripId: benTrip },
  });
  const pairing = await b.prisma.remoteShareAccount.findFirstOrThrow({ where: { userId: ben } });
  await b.prisma.shareTypePref.create({
    data: { userId: ben, remoteAccountId: pairing.id, places: false },
  });
  const before = await a.propagate.shareSnapshot(a.prisma, "placeVisit", visit.id);
  await a.prisma.placeVisit.update({ where: { id: visit.id }, data: { notes: "second" } });
  await a.propagate.propagateWrite(a.prisma, anna, "placeVisit", visit.id, before);
  while ((await a.outbox.runDeliveries()).sent > 0);
  const after = await b.prisma.placeVisit.findUniqueOrThrow({ where: { id: copy.id } });
  expect(after.notes).toBe("first");
});
