/**
 * Accepting an offer must not silently duplicate a trip the person already holds (2026-11-28: 20 of
 * 23 accepts in the Companion created a second copy). Across the two in-process servers: a match
 * answers 409 `SHARE_OFFER_HAS_LIKELY_COPY` with the candidates and creates nothing; `createNew`
 * overrides; no match creates as before; a trip already in a share group is not a candidate.
 */
import { addFlight, offerAndAccept, pairAcross } from "./sharedTripFixtures";
import { servers, user as harnessUser, useTwoServers, type Server } from "./twoServerHarness";

useTwoServers();
let a: Server;
let b: Server;
beforeAll(() => {
  ({ a, b } = servers);
});

async function setup(offered: { name: string; start?: string; end?: string }) {
  const anna = await harnessUser(a, "Anna");
  const ben = await harnessUser(b, "Ben");
  const remote = await pairAcross(a, anna, b, ben);
  const trip = await a.prisma.trip.create({
    data: {
      userId: anna,
      name: offered.name,
      startDay: offered.start ? new Date(offered.start) : null,
      endDay: offered.end ? new Date(offered.end) : null,
    },
  });
  await a.offers.offerTrip(anna, trip.id, remote.id);
  const [offer] = await b.offerInbox.listReceivedOffers(ben);
  return { anna, ben, offerId: offer.id };
}

const tripsOf = (userId: string) => b.prisma.trip.findMany({ where: { userId } });

describe("accepting an offer that matches a trip the receiver holds", () => {
  it("answers 409 SHARE_OFFER_HAS_LIKELY_COPY with the candidate and creates no trip", async () => {
    const { ben, offerId } = await setup({
      name: "Lissabon",
      start: "2030-06-01",
      end: "2030-06-08",
    });
    const own = await b.prisma.trip.create({
      data: {
        userId: ben,
        name: "Lissabon 2030",
        startDay: new Date("2030-06-01"),
        endDay: new Date("2030-06-08"),
      },
    });
    const error = (await b.offerInbox.acceptOffer(ben, offerId).catch((e) => e)) as {
      statusCode: number;
      code: string;
      extra: unknown;
    };
    expect(error.statusCode).toBe(409);
    expect(error.code).toBe("SHARE_OFFER_HAS_LIKELY_COPY");
    expect(error.extra).toMatchObject({
      hint: "link",
      candidates: [
        { id: own.id, title: "Lissabon 2030", startDay: "2030-06-01", endDay: "2030-06-08" },
      ],
    });
    expect((await tripsOf(ben)).map((t) => t.id)).toEqual([own.id]);
    // The offer is still open: linking or a createNew accept stays possible.
    expect(await b.offerInbox.listReceivedOffers(ben)).toHaveLength(1);
  });

  it("creates a new trip when the person says createNew", async () => {
    const { ben, offerId } = await setup({ name: "Porto" });
    await b.prisma.trip.create({ data: { userId: ben, name: "Porto" } });
    const { tripId } = await b.offerInbox.acceptOffer(ben, offerId, { createNew: true });
    expect(await tripsOf(ben)).toHaveLength(2);
    expect(
      (await b.prisma.trip.findUniqueOrThrow({ where: { id: tripId } })).shareGroupId
    ).not.toBeNull();
  });

  it("creates the trip as before when nothing matches", async () => {
    const { ben, offerId } = await setup({ name: "Tokio", start: "2031-03-01", end: "2031-03-09" });
    await b.prisma.trip.create({
      data: {
        userId: ben,
        name: "Oslo",
        startDay: new Date("2029-01-01"),
        endDay: new Date("2029-01-05"),
      },
    });
    await b.offerInbox.acceptOffer(ben, offerId);
    expect(await tripsOf(ben)).toHaveLength(2);
  });

  it("does not count a trip that is already a shared copy as a likely copy", async () => {
    const anna = await harnessUser(a, "Anna");
    const ben = await harnessUser(b, "Ben");
    const remote = await pairAcross(a, anna, b, ben);
    const first = await a.prisma.trip.create({ data: { userId: anna, name: "Madeira" } });
    await offerAndAccept(a, anna, first.id, remote.id, b, ben);
    // A second, differently shared trip of the same name is a new trip, not a copy of Ben's.
    const second = await a.prisma.trip.create({ data: { userId: anna, name: "Madeira" } });
    await a.offers.offerTrip(anna, second.id, remote.id);
    const offer = (await b.offerInbox.listReceivedOffers(ben))[0];
    await b.offerInbox.acceptOffer(ben, offer.id);
    expect(await tripsOf(ben)).toHaveLength(2);
  });

  it("leaves the receiver's matching flight on its own trip and copies it into the accepted trip (2026-11-28: accept moved 25 flights)", async () => {
    const { anna, ben, offerId } = await setup({ name: "Lissabon" });
    const annasTrip = await a.prisma.trip.findFirstOrThrow({ where: { userId: anna } });
    await addFlight(a, anna, annasTrip.id);
    // The flight was added after the offer; the offer carries the trip, the entries follow it.
    const bensTrip = await b.prisma.trip.create({ data: { userId: ben, name: "Portugal" } });
    const bens = await addFlight(b, ben, bensTrip.id);

    const { tripId } = await b.offerInbox.acceptOffer(ben, offerId, { createNew: true });
    await a.outbox.runDeliveries();

    const untouched = await b.prisma.flight.findUniqueOrThrow({ where: { id: bens.id } });
    expect(untouched.tripId).toBe(bensTrip.id);
    expect(untouched.shareKey).toBeNull();
    const copies = await b.prisma.flight.findMany({ where: { tripId } });
    expect(copies).toHaveLength(1);
    expect(copies[0].id).not.toBe(bens.id);
    // Never silent: the copy is told as possibly a duplicate of the flight on "Portugal".
    const notice = await b.prisma.shareNotice.findFirstOrThrow({
      where: { userId: ben, kind: "created", entityType: "flight" },
    });
    expect((notice.after as Record<string, unknown>).possibleDuplicate).toMatchObject({
      entryId: bens.id,
      tripId: bensTrip.id,
    });
  });
});
