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
  const moved = new Map<ShareEntity, string[]>();
  for (const entity of SHARE_ENTITIES) {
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
});
