import { afterAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { randomUUID } from "crypto";
import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { createDocument } from "../../services/documents/documentService";
import { propagateWrite, shareSnapshot } from "../../services/sharing/propagate";
import { decidePending } from "../../services/sharing/pending/decide";
import { resyncLinkedTrip } from "../../services/sharing/resyncMissing";
import { shareTrip } from "../../services/sharing/shareTrip";
import {
  linkWithConsent,
  makeAccount,
  makeFullTrip,
  sharedPair,
  wipeShareTestAccounts,
  type TestAccount,
} from "./sharingFixtures";

/**
 * Owner, 2026-12-04: a business place visit names customers, so in a linked trip it is never
 * shared silently. Under the default "fragen" it is held for its author, who answers each visit
 * ("Freigeben" / "Privat lassen"); one inbox entry per trip grows with it. Until released, nothing
 * of it reaches the other member's tables.
 */
describe("sharing — business place visits ask their author first", () => {
  jest.setTimeout(60_000);
  let anna: TestAccount;
  let ben: TestAccount;
  const CUSTOMER = "Kunde Müller GmbH";

  beforeEach(async () => {
    await wipeShareTestAccounts();
    anna = await makeAccount("anna-biz");
    ben = await makeAccount("ben-biz");
  });
  afterAll(async () => {
    await wipeShareTestAccounts();
    await prisma.$disconnect();
  });

  async function annasVisit(tripId: string, purpose: string, name = CUSTOMER) {
    const place = await prisma.place.create({
      data: { userId: anna.id, name, category: "office", lat: 50.11, lon: 8.68 },
    });
    const visit = await prisma.placeVisit.create({
      data: {
        userId: anna.id,
        placeId: place.id,
        tripId,
        visitedAt: new Date("2025-05-03T10:00:00.000Z"),
        notes: `Meeting with ${name}`,
        purpose,
      },
    });
    await propagateWrite(prisma, anna.id, "placeVisit", visit.id);
    return visit;
  }

  const bensVisits = () => prisma.placeVisit.findMany({ where: { userId: ben.id } });
  const holds = () => request(app).get("/api/v1/sharing/business-holds").set("Cookie", anna.cookie);

  /** Everything of Ben's that a leak could land in, as one string. */
  async function bensFootprint(): Promise<string> {
    const [visits, places, notices, pending, docs] = await Promise.all([
      prisma.placeVisit.findMany({ where: { userId: ben.id } }),
      prisma.place.findMany({ where: { userId: ben.id } }),
      prisma.shareNotice.findMany({ where: { userId: ben.id } }),
      prisma.sharePendingItem.findMany({ where: { userId: ben.id }, include: { changes: true } }),
      prisma.document.findMany({ where: { userId: ben.id } }),
    ]);
    return JSON.stringify({ visits, places, notices, pending, docs });
  }

  it("holds a business visit: no key, no copy, and nothing of it in the member's tables", async () => {
    const pair = await sharedPair(anna, ben);
    const visit = await annasVisit(pair.full.trip.id, "business");
    await createDocument({
      userId: anna.id,
      buffer: Buffer.from(`%PDF-1.4\n% ${randomUUID()}\n%%EOF\n`),
      originalName: "Angebot-Mueller.pdf",
      declaredMime: "application/pdf",
      entry: { type: "placeVisit", id: visit.id },
    });

    expect((await prisma.placeVisit.findUniqueOrThrow({ where: { id: visit.id } })).shareKey).toBe(
      null
    );
    expect(await bensVisits()).toEqual([]);
    const footprint = await bensFootprint();
    expect(footprint).not.toContain("Müller");
    expect(footprint).not.toContain("Angebot-Mueller");
    const hold = await prisma.shareBusinessHold.findUniqueOrThrow({
      where: { placeVisitId: visit.id },
    });
    expect(hold).toMatchObject({ userId: anna.id, state: "pending", kind: "create" });
  });

  it("still shares a private visit as before", async () => {
    const pair = await sharedPair(anna, ben);
    await annasVisit(pair.full.trip.id, "private", "Torre de Belém");
    const [copy] = await bensVisits();
    expect(copy?.notes).toBe("Meeting with Torre de Belém");
    expect(await prisma.shareBusinessHold.count({ where: { userId: anna.id } })).toBe(0);
  });

  it("grows one inbox entry per trip instead of one per visit, with counts only in its heading", async () => {
    const pair = await sharedPair(anna, ben);
    await annasVisit(pair.full.trip.id, "business", "Kunde A");
    await annasVisit(pair.full.trip.id, "business", "Kunde B");
    await annasVisit(pair.full.trip.id, "business", "Kunde C");
    const res = await holds();
    expect(res.status).toBe(200);
    expect(res.body.data.trips).toHaveLength(1);
    expect(res.body.data.trips[0]).toMatchObject({
      tripId: pair.full.trip.id,
      mode: "ask",
      count: 3,
    });
    const count = await request(app).get("/api/v1/sharing/inbox/count").set("Cookie", anna.cookie);
    expect(count.body.data.businessHolds).toBe(1);
    // The member is never told anything is waiting.
    const bens = await request(app).get("/api/v1/sharing/business-holds").set("Cookie", ben.cookie);
    expect(bens.body.data.trips).toEqual([]);
  });

  it("'Freigeben' shares exactly the chosen visit, and its document follows", async () => {
    const pair = await sharedPair(anna, ben);
    const first = await annasVisit(pair.full.trip.id, "business", "Kunde A");
    await annasVisit(pair.full.trip.id, "business", "Kunde B");
    await createDocument({
      userId: anna.id,
      buffer: Buffer.from(`%PDF-1.4\n% ${randomUUID()}\n%%EOF\n`),
      originalName: "Kunde-A.pdf",
      declaredMime: "application/pdf",
      entry: { type: "placeVisit", id: first.id },
    });
    const hold = await prisma.shareBusinessHold.findUniqueOrThrow({
      where: { placeVisitId: first.id },
    });
    // Ben cannot release Anna's hold.
    const foreign = await request(app)
      .post("/api/v1/sharing/business-holds/release")
      .set("Cookie", ben.cookie)
      .send({ holdIds: [hold.id] });
    expect(foreign.body.data.released).toBe(0);
    expect(await bensVisits()).toEqual([]);

    const res = await request(app)
      .post("/api/v1/sharing/business-holds/release")
      .set("Cookie", anna.cookie)
      .send({ holdIds: [hold.id] });
    expect(res.status).toBe(200);
    expect(res.body.data.released).toBe(1);
    const copies = await bensVisits();
    expect(copies.map((v) => v.notes)).toEqual(["Meeting with Kunde A"]);
    const docLinks = await prisma.documentLink.findMany({
      where: { placeVisitId: first.id, shareKey: { not: null } },
    });
    expect(docLinks).toHaveLength(1);
    const left = (await holds()).body.data.trips;
    expect(left[0].count).toBe(1);
    expect(left[0].entries[0].placeName).toBe("Kunde B");
  });

  it("remembers 'Privat lassen': a later edit neither shares nor asks again", async () => {
    const pair = await sharedPair(anna, ben);
    const visit = await annasVisit(pair.full.trip.id, "business");
    const hold = await prisma.shareBusinessHold.findUniqueOrThrow({
      where: { placeVisitId: visit.id },
    });
    const res = await request(app)
      .post("/api/v1/sharing/business-holds/keep-private")
      .set("Cookie", anna.cookie)
      .send({ holdIds: [hold.id] });
    expect(res.body.data.kept).toBe(1);

    const before = await shareSnapshot(prisma, "placeVisit", visit.id);
    await prisma.placeVisit.update({ where: { id: visit.id }, data: { notes: "Follow-up" } });
    await propagateWrite(prisma, anna.id, "placeVisit", visit.id, before);
    expect(await bensVisits()).toEqual([]);
    expect((await holds()).body.data.trips).toEqual([]);
    expect(
      (await prisma.shareBusinessHold.findUniqueOrThrow({ where: { placeVisitId: visit.id } }))
        .state
    ).toBe("private");
  });

  it("follows the per-group setting: 'immer teilen' releases and shares, 'nie teilen' neither holds nor shares", async () => {
    const pair = await sharedPair(anna, ben);
    await annasVisit(pair.full.trip.id, "business", "Kunde A");
    const url = `/api/v1/sharing/trips/${pair.full.trip.id}/business-mode`;
    expect((await request(app).get(url).set("Cookie", anna.cookie)).body.data).toEqual({
      mode: "ask",
      explicit: false,
    });

    const share = await request(app).put(url).set("Cookie", anna.cookie).send({ mode: "share" });
    expect(share.body.data).toMatchObject({ mode: "share", released: 1 });
    await annasVisit(pair.full.trip.id, "business", "Kunde B");
    expect((await bensVisits()).length).toBe(2);

    await request(app).put(url).set("Cookie", anna.cookie).send({ mode: "never" });
    await annasVisit(pair.full.trip.id, "business", "Kunde C");
    expect((await bensVisits()).length).toBe(2);
    // Nothing is asked; the two the group already holds are kept private from now on.
    expect(
      await prisma.shareBusinessHold.count({ where: { userId: anna.id, state: "pending" } })
    ).toBe(0);
    expect(
      await prisma.shareBusinessHold.count({ where: { userId: anna.id, state: "private" } })
    ).toBe(2);

    // Another account's trip answers like one that does not exist.
    const foreign = await request(app).put(url).set("Cookie", ben.cookie).send({ mode: "share" });
    expect(foreign.status).toBe(404);
  });

  it("holds a business visit that was already on the trip when it is first shared", async () => {
    const full = await makeFullTrip(anna);
    const visit = await annasVisit(full.trip.id, "business");
    const companion = await linkWithConsent(anna, ben);
    await shareTrip(anna.id, full.trip.id, companion.id);
    expect(await bensVisits()).toEqual([]);
    expect((await bensFootprint()).includes("Müller")).toBe(false);
    expect(
      (await prisma.shareBusinessHold.findUniqueOrThrow({ where: { placeVisitId: visit.id } }))
        .state
    ).toBe("pending");
  });

  it("holds the change when a shared visit turns business, and releases it on 'Freigeben'", async () => {
    const pair = await sharedPair(anna, ben);
    const visit = await annasVisit(pair.full.trip.id, "private", "Café");
    const before = await shareSnapshot(prisma, "placeVisit", visit.id);
    await prisma.placeVisit.update({
      where: { id: visit.id },
      data: { purpose: "business", notes: `Lunch with ${CUSTOMER}` },
    });
    await propagateWrite(prisma, anna.id, "placeVisit", visit.id, before);
    const [copy] = await bensVisits();
    expect(copy.notes).toBe("Meeting with Café");
    expect(copy.purpose).toBe("private");

    const hold = await prisma.shareBusinessHold.findUniqueOrThrow({
      where: { placeVisitId: visit.id },
    });
    expect(hold.kind).toBe("update");
    await request(app)
      .post("/api/v1/sharing/business-holds/release")
      .set("Cookie", anna.cookie)
      .send({ holdIds: [hold.id] });
    const [after] = await bensVisits();
    expect(after.notes).toBe(`Lunch with ${CUSTOMER}`);
    expect(after.purpose).toBe("business");
  });
  it("keeps a 'Privat lassen' visit private after the mode turns to 'immer teilen' and after an edit", async () => {
    const pair = await sharedPair(anna, ben);
    const visit = await annasVisit(pair.full.trip.id, "business");
    const hold = await prisma.shareBusinessHold.findUniqueOrThrow({
      where: { placeVisitId: visit.id },
    });
    await request(app)
      .post("/api/v1/sharing/business-holds/keep-private")
      .set("Cookie", anna.cookie)
      .send({ holdIds: [hold.id] });
    await request(app)
      .put(`/api/v1/sharing/trips/${pair.full.trip.id}/business-mode`)
      .set("Cookie", anna.cookie)
      .send({ mode: "share" });
    const before = await shareSnapshot(prisma, "placeVisit", visit.id);
    await prisma.placeVisit.update({ where: { id: visit.id }, data: { notes: "Edited" } });
    await propagateWrite(prisma, anna.id, "placeVisit", visit.id, before);
    await resyncLinkedTrip(anna.id, pair.full.trip.id);
    expect(await bensVisits()).toEqual([]);
    expect((await bensFootprint()).includes("Müller")).toBe(false);
  });

  it("holds a document filed on a shared visit whose turn to business waits, and releases it with the update", async () => {
    const pair = await sharedPair(anna, ben);
    const visit = await annasVisit(pair.full.trip.id, "private", "Café");
    const before = await shareSnapshot(prisma, "placeVisit", visit.id);
    await prisma.placeVisit.update({ where: { id: visit.id }, data: { purpose: "business" } });
    await propagateWrite(prisma, anna.id, "placeVisit", visit.id, before);
    await createDocument({
      userId: anna.id,
      buffer: Buffer.from(`%PDF-1.4\n% ${randomUUID()}\n%%EOF\n`),
      originalName: "Angebot-Mueller.pdf",
      declaredMime: "application/pdf",
      entry: { type: "placeVisit", id: visit.id },
    });
    expect(await bensFootprint()).not.toContain("Angebot-Mueller");
    const linkKey = () =>
      prisma.documentLink.findFirstOrThrow({ where: { placeVisitId: visit.id } });
    expect((await linkKey()).shareKey).toBeNull();

    const hold = await prisma.shareBusinessHold.findUniqueOrThrow({
      where: { placeVisitId: visit.id },
    });
    await request(app)
      .post("/api/v1/sharing/business-holds/release")
      .set("Cookie", anna.cookie)
      .send({ holdIds: [hold.id] });
    expect((await linkKey()).shareKey).not.toBeNull();
  });

  it("does not let a shared business visit sync unasked after 'nie teilen' and back to 'fragen'", async () => {
    const pair = await sharedPair(anna, ben);
    const url = `/api/v1/sharing/trips/${pair.full.trip.id}/business-mode`;
    await request(app).put(url).set("Cookie", anna.cookie).send({ mode: "share" });
    const visit = await annasVisit(pair.full.trip.id, "business", "Kunde A");
    expect((await bensVisits()).length).toBe(1);
    await request(app).put(url).set("Cookie", anna.cookie).send({ mode: "never" });
    await request(app).put(url).set("Cookie", anna.cookie).send({ mode: "ask" });
    const before = await shareSnapshot(prisma, "placeVisit", visit.id);
    await prisma.placeVisit.update({ where: { id: visit.id }, data: { notes: CUSTOMER } });
    await propagateWrite(prisma, anna.id, "placeVisit", visit.id, before);
    expect((await bensFootprint()).includes("Müller")).toBe(false);
  });
  it("keeps a held update's facts through 'nie teilen', so a later 'Teilen' still sends them", async () => {
    const pair = await sharedPair(anna, ben);
    const visit = await annasVisit(pair.full.trip.id, "private", "Café");
    const before = await shareSnapshot(prisma, "placeVisit", visit.id);
    await prisma.placeVisit.update({
      where: { id: visit.id },
      data: { purpose: "business", notes: "Held note" },
    });
    await propagateWrite(prisma, anna.id, "placeVisit", visit.id, before);
    await request(app)
      .put(`/api/v1/sharing/trips/${pair.full.trip.id}/business-mode`)
      .set("Cookie", anna.cookie)
      .send({ mode: "never" });
    const hold = await prisma.shareBusinessHold.findUniqueOrThrow({
      where: { placeVisitId: visit.id },
    });
    expect(hold.state).toBe("private");
    await request(app)
      .post("/api/v1/sharing/business-holds/release")
      .set("Cookie", anna.cookie)
      .send({ holdIds: [hold.id] });
    const [copy] = await bensVisits();
    expect(copy.notes).toBe("Held note");
  });
  it("holds a timeline stop wrapping a held business visit, and releases it with the visit", async () => {
    const pair = await sharedPair(anna, ben);
    const visit = await annasVisit(pair.full.trip.id, "business");
    const stop = await prisma.tripStop.create({
      data: {
        tripId: pair.full.trip.id,
        title: CUSTOMER,
        notes: `Contract with ${CUSTOMER}`,
        domain: "poi",
        sourceId: visit.id,
        orderIdx: 99,
      },
    });
    await propagateWrite(prisma, anna.id, "stop", stop.id);
    const bensStops = () =>
      prisma.tripStop.findMany({ where: { tripId: pair.memberTrip.id, title: CUSTOMER } });
    expect(await bensStops()).toEqual([]);
    expect((await prisma.tripStop.findUniqueOrThrow({ where: { id: stop.id } })).shareKey).toBe(
      null
    );
    await resyncLinkedTrip(anna.id, pair.full.trip.id);
    expect(await bensStops()).toEqual([]);

    const hold = await prisma.shareBusinessHold.findUniqueOrThrow({
      where: { placeVisitId: visit.id },
    });
    await request(app)
      .post("/api/v1/sharing/business-holds/release")
      .set("Cookie", anna.cookie)
      .send({ holdIds: [hold.id] });
    expect(await bensStops()).toHaveLength(1);
  });

  it("does not settle text between linked visits while one side is a held business visit", async () => {
    const annas = await makeFullTrip(anna);
    const bens = await makeFullTrip(ben);
    await annasVisit(annas.trip.id, "business");
    const bensPlace = await prisma.place.create({
      data: { userId: ben.id, name: CUSTOMER, category: "office", lat: 50.11, lon: 8.68 },
    });
    const bensVisit = await prisma.placeVisit.create({
      data: {
        userId: ben.id,
        placeId: bensPlace.id,
        tripId: bens.trip.id,
        visitedAt: new Date("2025-05-03T10:00:00.000Z"),
        notes: "Ben's own note",
        purpose: "private",
      },
    });
    await linkWithConsent(anna, ben);
    const proposal = await request(app)
      .post(`/api/v1/sharing/trips/${annas.trip.id}/link-proposal`)
      .set("Cookie", anna.cookie)
      .send({ userId: ben.id })
      .expect(200);
    await request(app)
      .post(`/api/v1/sharing/link-proposals/${proposal.body.data.id}/link`)
      .set("Cookie", ben.cookie)
      .send({ tripId: bens.trip.id, decision: "theirs" })
      .expect(200);

    const after = await prisma.placeVisit.findUniqueOrThrow({ where: { id: bensVisit.id } });
    expect(after.notes).toBe("Ben's own note");
    expect(after.shareKey).not.toBeNull();
    expect((await bensFootprint()).includes(`Meeting with ${CUSTOMER}`)).toBe(false);
    const hold = await prisma.shareBusinessHold.findFirstOrThrow({ where: { userId: anna.id } });
    expect(hold).toMatchObject({ state: "pending", kind: "update" });

    await request(app)
      .post("/api/v1/sharing/business-holds/release")
      .set("Cookie", anna.cookie)
      .send({ holdIds: [hold.id] });
    expect((await prisma.placeVisit.findUniqueOrThrow({ where: { id: bensVisit.id } })).notes).toBe(
      `Meeting with ${CUSTOMER}`
    );
  });
  it("sends on release what changed on a shared stop and document while their visit was held", async () => {
    const pair = await sharedPair(anna, ben);
    const visit = await annasVisit(pair.full.trip.id, "private", "Café");
    const stop = await prisma.tripStop.create({
      data: {
        tripId: pair.full.trip.id,
        title: "Café",
        domain: "poi",
        sourceId: visit.id,
        orderIdx: 98,
      },
    });
    await propagateWrite(prisma, anna.id, "stop", stop.id);
    const { document } = await createDocument({
      userId: anna.id,
      buffer: Buffer.from(`%PDF-1.4\n% ${randomUUID()}\n%%EOF\n`),
      originalName: "Bon.pdf",
      declaredMime: "application/pdf",
      entry: { type: "placeVisit", id: visit.id },
    });
    const item = await prisma.sharePendingItem.findFirstOrThrow({
      where: { userId: ben.id, handledAt: null },
    });
    await decidePending(ben.id, item.id, "apply");
    const bensStop = () =>
      prisma.tripStop.findFirstOrThrow({
        where: { tripId: pair.memberTrip.id, sourceId: { not: null }, orderIdx: 98 },
      });
    const bensDoc = () =>
      prisma.document.findFirstOrThrow({ where: { userId: ben.id, sha256: document.sha256 } });
    expect((await bensStop()).title).toBe("Café");
    expect((await bensDoc()).originalName).toBe("Bon.pdf");

    // The visit turns business: held. Edits to its stop and document meanwhile stay here.
    const before = await shareSnapshot(prisma, "placeVisit", visit.id);
    await prisma.placeVisit.update({ where: { id: visit.id }, data: { purpose: "business" } });
    await propagateWrite(prisma, anna.id, "placeVisit", visit.id, before);
    const stopBefore = await shareSnapshot(prisma, "stop", stop.id);
    await prisma.tripStop.update({ where: { id: stop.id }, data: { title: CUSTOMER } });
    await propagateWrite(prisma, anna.id, "stop", stop.id, stopBefore);
    const link = await prisma.documentLink.findFirstOrThrow({ where: { documentId: document.id } });
    const linkBefore = await shareSnapshot(prisma, "document", link.id);
    await prisma.document.update({
      where: { id: document.id },
      data: { originalName: "Angebot-Mueller.pdf" },
    });
    await propagateWrite(prisma, anna.id, "document", link.id, linkBefore);
    expect((await bensStop()).title).toBe("Café");
    expect((await bensDoc()).originalName).toBe("Bon.pdf");

    const hold = await prisma.shareBusinessHold.findUniqueOrThrow({
      where: { placeVisitId: visit.id },
    });
    await request(app)
      .post("/api/v1/sharing/business-holds/release")
      .set("Cookie", anna.cookie)
      .send({ holdIds: [hold.id] });
    expect((await bensStop()).title).toBe(CUSTOMER);
    expect((await bensDoc()).originalName).toBe("Angebot-Mueller.pdf");
  });
});
