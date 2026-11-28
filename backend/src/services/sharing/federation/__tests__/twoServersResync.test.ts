/**
 * Resync of a linked trip across servers (rc.52). Found on real data on 2026-11-28: of fifty trips
 * linked between two servers, not one timeline stop had reached the other side, and a few stays and
 * rail legs were missing in one direction. Linking an existing trip (forgejo#440) creates nothing —
 * every entry only the home held is remembered as `skip` and never copied, also not when the home
 * sends its entries again — and the other side never holds a timeline stop to pair with. Nothing
 * repaired that afterwards; "Fehlende Einträge nachholen" (`resyncLinkedTrip`) now does.
 */
import { addFlight, pairAcross } from "./sharedTripFixtures";
import { servers, user, useTwoServers, type Server } from "./twoServerHarness";

useTwoServers();
let a: Server;
let b: Server;
beforeAll(() => {
  ({ a, b } = servers);
});

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

async function stay(
  s: Server,
  userId: string,
  tripId: string,
  name: string,
  dates: [string, string]
) {
  const lodging = await s.prisma.lodging.create({
    data: {
      userId,
      name,
      city: "Abu Dhabi",
      country: "AE",
      isoCountryCode: "AE",
      lat: 24.4615,
      lon: 54.3172,
    },
  });
  return s.prisma.lodgingStay.create({
    data: {
      userId,
      tripId,
      lodgingId: lodging.id,
      checkIn: day(dates[0]),
      checkOut: day(dates[1]),
      checkInDate: day(dates[0]),
      checkOutDate: day(dates[1]),
      stayZone: "Asia/Dubai",
    },
  });
}

const rail = (userId: string, tripId: string) => ({
  userId,
  tripId,
  depStationName: "Orlando",
  depLat: 28.53,
  depLon: -81.38,
  arrStationName: "Miami",
  arrLat: 25.77,
  arrLon: -80.19,
  departureTime: new Date("2010-04-20T14:00:00.000Z"),
  depTimezone: "America/New_York",
  arrTimezone: "America/New_York",
});

async function deliverAll() {
  for (let i = 0; i < 10; i++) {
    const sent = (await a.outbox.runDeliveries()).sent + (await b.outbox.runDeliveries()).sent;
    if (sent === 0) return;
  }
}

/** Ben links Anna's offer with his own trip, which holds the same flight only. */
async function link(anna: string, ben: string, annasTripId: string, bensTripId: string) {
  const remote = await a.prisma.remoteShareAccount.findFirstOrThrow({
    where: { userId: anna, origin: b.origin },
  });
  await a.offers.offerTrip(anna, annasTripId, remote.id);
  const [offer] = await b.offerInbox.listReceivedOffers(ben);
  await b.offerLink.linkOffer(ben, offer.id, bensTripId, "both");
  await deliverAll();
}

/** Anna (A, the home) holds a rail leg, a stay and a timeline stop Ben's linked trip lacks. */
async function linkedTrip() {
  const anna = await user(a, "Anna");
  const ben = await user(b, "Ben");
  await pairAcross(a, anna, b, ben);
  const annasTrip = await a.prisma.trip.create({ data: { userId: anna, name: "Florida 2010" } });
  await addFlight(a, anna, annasTrip.id);
  await a.prisma.railJourney.create({ data: rail(anna, annasTrip.id) });
  await stay(a, anna, annasTrip.id, "Hotel Bijou", ["2010-04-21", "2010-04-23"]);
  const annasStop = await a.prisma.tripStop.create({
    data: { tripId: annasTrip.id, title: "Everglades", lat: 25.29, lon: -80.89 },
  });
  const bensTrip = await b.prisma.trip.create({ data: { userId: ben, name: "Florida" } });
  await addFlight(b, ben, bensTrip.id);
  await link(anna, ben, annasTrip.id, bensTrip.id);
  return { anna, ben, annasTrip, bensTrip, annasStop };
}

/** The person confirms other members' changes first (owner, 2026-11-28). */
const confirmMode = (s: Server, userId: string) =>
  s.prisma.userSettings.upsert({
    where: { userId },
    update: { shareChangesMode: "confirm" },
    create: { userId, data: {}, shareChangesMode: "confirm" },
  });

const countsOn = async (s: Server, tripId: string) => ({
  rail: await s.prisma.railJourney.count({ where: { tripId } }),
  stays: await s.prisma.lodgingStay.count({ where: { tripId } }),
  stops: await s.prisma.tripStop.count({ where: { tripId } }),
});

describe("resync of a trip linked across servers", () => {
  it("a stop the home held when the trip was linked reaches the other server after the resync", async () => {
    const { ben, bensTrip, annasStop } = await linkedTrip();
    const key = (await a.prisma.tripStop.findUniqueOrThrow({ where: { id: annasStop.id } }))
      .shareKey;
    expect(key).not.toBeNull();
    // The defect: linked, delivered, and the stop is not on Ben's trip.
    expect(await b.prisma.tripStop.count({ where: { tripId: bensTrip.id } })).toBe(0);

    // Pulled from Ben's side: his server asks Anna's for what it lacks.
    const result = await b.resyncMissing.resyncLinkedTrip(ben, bensTrip.id);
    expect(result.remote).toEqual([
      expect.objectContaining({ status: "ok", sent: 0, requested: 3 }),
    ]);
    await deliverAll();
    const stops = await b.prisma.tripStop.findMany({ where: { tripId: bensTrip.id } });
    expect(stops.map((s) => [s.title, s.shareKey])).toEqual([["Everglades", key]]);
  });

  it("re-creates a missing keyed rail, stay and stop exactly once; a second resync is a no-op", async () => {
    const { anna, ben, annasTrip, bensTrip } = await linkedTrip();
    expect(await countsOn(b, bensTrip.id)).toEqual({ rail: 0, stays: 0, stops: 0 });

    // Pushed from the home's side this time.
    const first = await a.resyncMissing.resyncLinkedTrip(anna, annasTrip.id);
    expect(first.remote).toEqual([expect.objectContaining({ status: "ok", sent: 3 })]);
    await deliverAll();
    expect(await countsOn(b, bensTrip.id)).toEqual({ rail: 1, stays: 1, stops: 1 });
    const created = (await b.notices.listNotices(ben)).filter((n) => n.kind === "created");
    expect(created).toHaveLength(3);

    // Again from both sides: nothing missing, nothing sent, nothing doubled.
    const second = await a.resyncMissing.resyncLinkedTrip(anna, annasTrip.id);
    const third = await b.resyncMissing.resyncLinkedTrip(ben, bensTrip.id);
    expect(second.remote).toEqual([expect.objectContaining({ sent: 0, requested: 0 })]);
    expect(third.remote).toEqual([expect.objectContaining({ sent: 0, requested: 0 })]);
    await deliverAll();
    expect(await countsOn(b, bensTrip.id)).toEqual({ rail: 1, stays: 1, stops: 1 });
    expect(await countsOn(a, annasTrip.id)).toEqual({ rail: 1, stays: 1, stops: 1 });
  });

  it("an unpaired twin stay is proposed for linking, not copied, and linking pairs the two", async () => {
    const anna = await user(a, "Anna");
    const ben = await user(b, "Ben");
    await pairAcross(a, anna, b, ben);
    const annasTrip = await a.prisma.trip.create({ data: { userId: anna, name: "Abu Dhabi" } });
    await addFlight(a, anna, annasTrip.id);
    const annasStay = await stay(a, anna, annasTrip.id, "Emirates Palace", [
      "2023-04-22",
      "2023-04-25",
    ]);
    const bensTrip = await b.prisma.trip.create({ data: { userId: ben, name: "Abu Dhabi" } });
    await addFlight(b, ben, bensTrip.id);
    // The same house under a longer name: the link does not pair it, so both stays stay one-sided
    // — "Emirates Palace Mandarin Oriental 22.–25.04.2023" on both sides, never paired.
    const bensStay = await stay(b, ben, bensTrip.id, "Emirates Palace Mandarin Oriental", [
      "2023-04-22",
      "2023-04-25",
    ]);
    await link(anna, ben, annasTrip.id, bensTrip.id);
    expect(
      (await b.prisma.lodgingStay.findUniqueOrThrow({ where: { id: bensStay.id } })).shareKey
    ).toBeNull();

    await b.resyncMissing.resyncLinkedTrip(ben, bensTrip.id);
    await deliverAll();
    // Not copied: Ben still holds one stay, and a proposal names his own.
    expect(await b.prisma.lodgingStay.count({ where: { tripId: bensTrip.id } })).toBe(1);
    const proposal = (await b.notices.listNotices(ben)).find(
      (n) => (n.after as { possibleDuplicate?: { twin?: boolean } }).possibleDuplicate?.twin
    );
    expect(proposal?.after).toMatchObject({ possibleDuplicate: { entryId: bensStay.id } });

    await b.duplicateNotice.resolveDuplicate(ben, proposal!.id, "link");
    // Only Ben's row took the key; nothing is sent on in his name or the sender's.
    expect(await b.prisma.tripShareOutbox.count({ where: { kind: "entry-create" } })).toBe(0);
    const key = (await a.prisma.lodgingStay.findUniqueOrThrow({ where: { id: annasStay.id } }))
      .shareKey;
    const linked = await b.prisma.lodgingStay.findUniqueOrThrow({ where: { id: bensStay.id } });
    expect(linked.shareKey).toBe(key);
    // Paired now: a second resync neither copies nor proposes again.
    await b.resyncMissing.resyncLinkedTrip(ben, bensTrip.id);
    await deliverAll();
    expect(await b.prisma.lodgingStay.count({ where: { tripId: bensTrip.id } })).toBe(1);
    expect(await a.prisma.lodgingStay.count({ where: { tripId: annasTrip.id } })).toBe(1);
    const proposals = (await b.notices.listNotices(ben)).filter(
      (n) => (n.after as { possibleDuplicate?: { twin?: boolean } }).possibleDuplicate?.twin
    );
    expect(proposals).toHaveLength(1);
  });

  it("a stop created in a linked trip after the link crosses without a resync", async () => {
    const { anna, annasTrip, bensTrip } = await linkedTrip();
    const stop = await a.prisma.tripStop.create({
      data: { tripId: annasTrip.id, title: "Key West", lat: 24.55, lon: -81.78 },
    });
    await a.propagate.propagateWrite(a.prisma, anna, "stop", stop.id);
    await deliverAll();
    const titles = (await b.prisma.tripStop.findMany({ where: { tripId: bensTrip.id } })).map(
      (s) => s.title
    );
    expect(titles).toEqual(["Key West"]);
  });

  it("on a spoke, an entry the person did not bring in is withheld, their own is sent", async () => {
    const { ben, annasTrip, bensTrip } = await linkedTrip();
    const groupId = (await b.prisma.trip.findUniqueOrThrow({ where: { id: bensTrip.id } }))
      .shareGroupId as string;
    const ride = (key: string, to: string) => ({
      userId: ben,
      tripId: bensTrip.id,
      shareKey: key,
      depStationName: "Tampa",
      depLat: 38.7,
      depLon: -9.1,
      arrLat: 38.8,
      arrLon: -9.4,
      arrStationName: to,
      departureTime: new Date("2010-04-22T09:00:00Z"),
    });
    const foreign = "1a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d";
    const own = "9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b";
    // A keyed ride on Ben's trip that nobody here is recorded for (a received copy), and one Ben made.
    await b.prisma.busJourney.create({ data: ride(foreign, "Sarasota") });
    await b.prisma.busJourney.create({ data: ride(own, "Naples") });
    await b.prisma.tripShareEntryAuthor.create({
      data: { groupId, shareKey: own, authorRef: `local:${ben}` },
    });

    const result = await b.resyncMissing.resyncLinkedTrip(ben, bensTrip.id);
    expect(result.remote).toEqual([expect.objectContaining({ sent: 1, withheld: 1 })]);
    await deliverAll();
    const keys = (await a.prisma.busJourney.findMany({ where: { tripId: annasTrip.id } })).map(
      (r) => r.shareKey
    );
    expect(keys).toEqual([own]);
  });
  it("entries the OTHER member resyncs across servers wait as pending creates in confirm mode", async () => {
    const { anna, ben, annasTrip, bensTrip } = await linkedTrip();
    await confirmMode(b, ben);

    const result = await a.resyncMissing.resyncLinkedTrip(anna, annasTrip.id);
    expect(result.remote).toEqual([expect.objectContaining({ status: "ok", sent: 3 })]);
    await deliverAll();
    expect(await countsOn(b, bensTrip.id)).toEqual({ rail: 0, stays: 0, stops: 0 });
    const pending = await b.prisma.sharePendingChange.findMany({
      where: { item: { userId: ben } },
    });
    expect(pending.map((p) => p.kind)).toEqual(["create", "create", "create"]);
  });

  it("entries the receiver asks for across servers apply directly, even in confirm mode", async () => {
    const { ben, bensTrip } = await linkedTrip();
    await confirmMode(b, ben);

    const result = await b.resyncMissing.resyncLinkedTrip(ben, bensTrip.id);
    expect(result.remote).toEqual([expect.objectContaining({ status: "ok", requested: 3 })]);
    await deliverAll();
    expect(await countsOn(b, bensTrip.id)).toEqual({ rail: 1, stays: 1, stops: 1 });
    expect(await b.prisma.sharePendingChange.count({ where: { item: { userId: ben } } })).toBe(0);
  });
  it("a key the receiver asked for and later removed waits as pending when it is resent", async () => {
    const { anna, ben, annasTrip, bensTrip } = await linkedTrip();
    await confirmMode(b, ben);
    await b.resyncMissing.resyncLinkedTrip(ben, bensTrip.id);
    await deliverAll();
    expect(await countsOn(b, bensTrip.id)).toEqual({ rail: 1, stays: 1, stops: 1 });

    // Ben removes the rail leg; the other server sends the same key again.
    await b.prisma.railJourney.deleteMany({ where: { tripId: bensTrip.id } });
    await a.resyncMissing.resyncLinkedTrip(anna, annasTrip.id);
    await deliverAll();
    expect(await b.prisma.railJourney.count({ where: { tripId: bensTrip.id } })).toBe(0);
    const pending = await b.prisma.sharePendingChange.findMany({
      where: { item: { userId: ben } },
    });
    expect(pending.map((p) => [p.kind, p.entityType])).toEqual([["create", "rail"]]);
  });
});
