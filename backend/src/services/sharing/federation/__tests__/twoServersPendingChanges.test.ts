/**
 * Held changes across two servers (owner, 2026-11-28): the receiving server decides whether a
 * change waits for its person's confirmation, so the wire format is unchanged and the
 * acknowledgement means "received", not "applied". Anna on A shares a flight with Ben on B; both
 * keep the default (`confirm`).
 */
import { A, servers, user as harnessUser, useTwoServers, type Server } from "./twoServerHarness";

useTwoServers();
let a: Server;
let b: Server;
const savedDefault = process.env.SHARE_CHANGES_DEFAULT_MODE;
beforeAll(() => {
  ({ a, b } = servers);
});
afterAll(() => {
  process.env.SHARE_CHANGES_DEFAULT_MODE = savedDefault;
});

async function sharedFlight() {
  // The share itself is an accepted offer, set up with the old immediate apply.
  process.env.SHARE_CHANGES_DEFAULT_MODE = "auto";
  const anna = await harnessUser(a, "Anna");
  const ben = await harnessUser(b, "Ben");
  const { code } = await a.invites.createTripInvite(anna);
  await b.claim.claimTripInvite(ben, code);
  const remote = await a.prisma.remoteShareAccount.findFirstOrThrow({ where: { userId: anna } });
  const trip = await a.prisma.trip.create({ data: { userId: anna, name: "Lissabon" } });
  const flight = await a.prisma.flight.create({
    data: {
      userId: anna,
      tripId: trip.id,
      flightNumber: "TP571",
      depIata: "FRA",
      arrIata: "LIS",
      depLat: 50.03,
      depLon: 8.57,
      arrLat: 38.77,
      arrLon: -9.13,
      departureTime: new Date("2030-06-01T08:00:00.000Z"),
      depTimezone: "Europe/Berlin",
      gate: "A1",
    },
  });
  await a.offers.offerTrip(anna, trip.id, remote.id);
  const [offer] = await b.offerInbox.listReceivedOffers(ben);
  const { tripId: benTrip } = await b.offerInbox.acceptOffer(ben, offer.id);
  await a.outbox.runDeliveries();
  const benFlight = await b.prisma.flight.findFirstOrThrow({ where: { tripId: benTrip } });
  delete process.env.SHARE_CHANGES_DEFAULT_MODE;
  return { anna, ben, trip, flight, benTrip, benFlight };
}

async function setGate(s: Server, userId: string, flightId: string, gate: string) {
  await s.prisma.$transaction(async (tx) => {
    const before = await s.propagate.shareSnapshot(tx, "flight", flightId);
    await tx.flight.update({ where: { id: flightId }, data: { gate } });
    await s.propagate.propagateWrite(tx, userId, "flight", flightId, before);
  });
}

const gateOf = async (s: Server, id: string) =>
  (await s.prisma.flight.findUniqueOrThrow({ where: { id } })).gate;

describe("a change from another server waits for confirmation", () => {
  it("the federated path: held on B, named, applied on confirm", async () => {
    const { anna, ben, flight, benFlight, benTrip } = await sharedFlight();
    await setGate(a, anna, flight.id, "B2");
    expect(await a.outbox.runDeliveries()).toMatchObject({ sent: 1 });
    expect(await gateOf(b, benFlight.id)).toBe("A1");
    const [item] = await b.pendingView.listPendingItems(ben);
    expect(item).toMatchObject({
      tripId: benTrip,
      remoteActor: { displayName: "Anna", origin: A },
      changes: [expect.objectContaining({ kind: "update", field: "gate", conflict: false })],
    });
    // Received, not applied: nothing comes back to Anna as a conflict.
    expect((await a.notices.listNotices(anna)).filter((n) => n.kind === "conflict")).toEqual([]);

    await b.pendingDecide.decidePending(ben, item.id, "apply");
    expect(await gateOf(b, benFlight.id)).toBe("B2");
    // The confirmed write is Ben's own and is not sent back.
    expect(await b.outbox.runDeliveries()).toMatchObject({ sent: 0 });
  });

  it("an edit on both sides is one pending conflict on each, never a conflict notice", async () => {
    const { anna, ben, flight, benFlight } = await sharedFlight();
    await setGate(b, ben, benFlight.id, "C3");
    await setGate(a, anna, flight.id, "B2");
    await a.outbox.runDeliveries();
    await b.outbox.runDeliveries();
    expect(await gateOf(a, flight.id)).toBe("B2");
    expect(await gateOf(b, benFlight.id)).toBe("C3");
    const [onB] = await b.pendingView.listPendingItems(ben);
    const [onA] = await a.pendingView.listPendingItems(anna);
    expect(onB.changes).toEqual([expect.objectContaining({ field: "gate", conflict: true })]);
    expect(onA.changes).toEqual([expect.objectContaining({ field: "gate", conflict: true })]);
    const conflicts = async (s: Server, id: string) =>
      (await s.notices.listNotices(id)).filter((n) => n.kind === "conflict");
    expect(await conflicts(a, anna)).toEqual([]);
    expect(await conflicts(b, ben)).toEqual([]);

    // Ben takes Anna's value; Anna keeps hers: the two converge without another message.
    await b.pendingDecide.decidePending(ben, onB.id, "apply");
    await a.pendingDecide.decidePending(anna, onA.id, "reject");
    expect(await gateOf(b, benFlight.id)).toBe("B2");
    expect(await gateOf(a, flight.id)).toBe("B2");
  });

  it("a delete from another server only notifies", async () => {
    const { anna, ben, flight, benFlight } = await sharedFlight();
    const gone = await a.propagate.shareSnapshot(a.prisma, "flight", flight.id);
    await a.prisma.$transaction(async (tx) => {
      await tx.flight.delete({ where: { id: flight.id } });
      await a.propagate.propagateDelete(tx, anna, gone);
    });
    await a.outbox.runDeliveries();
    expect(await b.prisma.flight.count({ where: { id: benFlight.id } })).toBe(1);
    const [item] = await b.pendingView.listPendingItems(ben);
    expect(item.changes).toEqual([expect.objectContaining({ kind: "delete", reason: "deleted" })]);
  });
});
