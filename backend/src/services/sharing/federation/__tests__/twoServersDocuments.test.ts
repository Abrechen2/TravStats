/**
 * Documents in linked trips across servers (2026-11-29): the metadata travels as an entry, waits
 * as a pending create, and the bytes cross on apply through a signed `share-doc-get` — verified by
 * size, hash and type before they become the receiver's own document. And the hub forward: an
 * entry withheld from one person at the home by their switch still reaches the third server.
 */
import { randomUUID } from "crypto";
import fs from "fs";

import { documentPath, sha256Hex, storedNameFor } from "../../../documents/documentStore";
import { offerAndAccept, pairAcross, threeServerTrip } from "./sharedTripFixtures";
import { servers, user, useThreeServers, type Server } from "./twoServerHarness";

useThreeServers();
let a: Server;
let b: Server;
let c: Server;
beforeAll(() => {
  ({ a, b, c } = servers);
});

const pdf = () => Buffer.from(`%PDF-1.4\n% ${randomUUID()}\n%%EOF\n`);

/** Anna files a PDF with her shared trip on A; the link is propagated like any write. */
async function annasDocument(anna: string, tripId: string, bytes = pdf()) {
  const sha256 = sha256Hex(bytes);
  const storedName = storedNameFor(sha256, ".pdf");
  fs.mkdirSync(require("path").dirname(documentPath(storedName)), { recursive: true });
  fs.writeFileSync(documentPath(storedName), bytes);
  const doc = await a.prisma.document.create({
    data: {
      userId: anna,
      storedName,
      originalName: "Boarding.pdf",
      mimetype: "application/pdf",
      sizeBytes: bytes.length,
      sha256,
      format: "pdf",
    },
  });
  const link = await a.prisma.documentLink.create({
    data: { documentId: doc.id, tripId, role: "primary", provenance: "user" },
  });
  await a.propagate.propagateWrite(a.prisma, anna, "document", link.id);
  while ((await a.outbox.runDeliveries()).sent > 0);
  return { doc, bytes, storedName };
}

async function linkedPair() {
  const anna = await user(a, "Anna");
  const ben = await user(b, "Ben");
  const remote = await pairAcross(a, anna, b, ben);
  const shared = await a.prisma.trip.create({ data: { userId: anna, name: "Lissabon" } });
  const benTrip = await offerAndAccept(a, anna, shared.id, remote.id, b, ben);
  return { anna, ben, shared, benTrip };
}

const pendingOn = (s: Server, userId: string) =>
  s.prisma.sharePendingItem.findFirst({
    where: { userId, handledAt: null },
    include: { changes: { where: { entityType: "document" } } },
  });

it("a document crosses servers on apply, bytes identical by sha256, filed with the trip", async () => {
  const { anna, ben, shared, benTrip } = await linkedPair();
  const { doc } = await annasDocument(anna, shared.id);
  expect(await b.prisma.document.count({ where: { userId: ben } })).toBe(0);
  const item = await pendingOn(b, ben);
  expect(item?.changes).toHaveLength(1);

  await b.pendingDecide.decidePending(ben, item!.id, "apply");
  const copy = await b.prisma.document.findFirstOrThrow({
    where: { userId: ben },
    include: { links: true },
  });
  expect(copy.sha256).toBe(doc.sha256);
  expect(sha256Hex(fs.readFileSync(documentPath(copy.storedName)))).toBe(doc.sha256);
  expect(copy.links[0]).toMatchObject({ tripId: benTrip, provenance: "shared" });
});

it("refuses bytes that do not match the announced hash, and writes nothing", async () => {
  const { anna, ben, shared } = await linkedPair();
  const { storedName } = await annasDocument(anna, shared.id);
  // The file on A changed after the share: what arrives is not what was announced.
  fs.writeFileSync(documentPath(storedName), pdf());
  const item = await pendingOn(b, ben);
  await expect(b.pendingDecide.decidePending(ben, item!.id, "apply")).rejects.toMatchObject({
    code: "SHARE_DOCUMENT_HASH_MISMATCH",
  });
  expect(await b.prisma.document.count({ where: { userId: ben } })).toBe(0);
});

it("withholds a document from a receiver who switched documents off for the pairing", async () => {
  const { anna, ben, shared } = await linkedPair();
  const pairing = await b.prisma.remoteShareAccount.findFirstOrThrow({ where: { userId: ben } });
  await b.prisma.shareTypePref.create({
    data: { userId: ben, remoteAccountId: pairing.id, documents: false },
  });
  await annasDocument(anna, shared.id);
  expect(await pendingOn(b, ben)).toBeNull();
});

it("refuses the byte read once the sender switched documents off, and keeps nothing", async () => {
  const { anna, ben, shared } = await linkedPair();
  const remote = await a.prisma.remoteShareAccount.findFirstOrThrow({ where: { userId: anna } });
  await annasDocument(anna, shared.id);
  await a.prisma.shareTypePref.create({
    data: { userId: anna, remoteAccountId: remote.id, documents: false },
  });
  const item = await pendingOn(b, ben);
  await expect(b.pendingDecide.decidePending(ben, item!.id, "apply")).rejects.toMatchObject({
    code: "SHARE_DOCUMENT_UNAVAILABLE",
  });
  expect(await b.prisma.document.count({ where: { userId: ben } })).toBe(0);
});

it("hub forward: an entry withheld from the home's person by their switch still reaches the third server", async () => {
  const { anna, ben, cleo, benTrip, cleoTrip } = await threeServerTrip(a, b, c);
  const toBen = await a.prisma.remoteShareAccount.findFirstOrThrow({
    where: { userId: anna, origin: b.origin },
  });
  await a.prisma.shareTypePref.create({
    data: { userId: anna, remoteAccountId: toBen.id, places: false },
  });
  const place = await b.prisma.place.create({
    data: { userId: ben, name: "Torre de Belém", category: "sight", lat: 38.6916, lon: -9.216 },
  });
  const visit = await b.prisma.placeVisit.create({
    data: { userId: ben, placeId: place.id, tripId: benTrip },
  });
  await b.propagate.propagateWrite(b.prisma, ben, "placeVisit", visit.id);
  while ((await b.outbox.runDeliveries()).sent > 0);
  while ((await a.outbox.runDeliveries()).sent > 0);
  expect(await a.prisma.placeVisit.count({ where: { userId: anna } })).toBe(0);
  expect(await c.prisma.placeVisit.count({ where: { userId: cleo, tripId: cleoTrip } })).toBe(1);
});

describe("the byte read serves only the pairing's own person's own documents", () => {
  /** Ben on B files a document; it reaches Anna (home A) and, relayed, Cleo on C — both pending. */
  async function bensRelayedDocument() {
    const trio = await threeServerTrip(a, b, c);
    const bytes = pdf();
    const sha256 = sha256Hex(bytes);
    const storedName = storedNameFor(sha256, ".pdf");
    fs.writeFileSync(documentPath(storedName), bytes);
    const doc = await b.prisma.document.create({
      data: {
        userId: trio.ben,
        storedName,
        originalName: "Ben.pdf",
        mimetype: "application/pdf",
        sizeBytes: bytes.length,
        sha256,
        format: "pdf",
      },
    });
    const link = await b.prisma.documentLink.create({
      data: { documentId: doc.id, tripId: trio.benTrip, role: "primary", provenance: "user" },
    });
    await b.propagate.propagateWrite(b.prisma, trio.ben, "document", link.id);
    while ((await b.outbox.runDeliveries()).sent > 0);
    while ((await a.outbox.runDeliveries()).sent > 0);
    const shareKey = (await b.prisma.documentLink.findUniqueOrThrow({ where: { id: link.id } }))
      .shareKey as string;
    return { ...trio, doc, storedName, shareKey };
  }

  it("a received copy is not served onward", async () => {
    const { anna, cleo, doc } = await bensRelayedDocument();
    // Anna takes it: her copy is fetched from B and is now a received copy on A.
    const annas = await pendingOn(a, anna);
    await a.pendingDecide.decidePending(anna, annas!.id, "apply");
    expect(await a.prisma.document.count({ where: { userId: anna, sha256: doc.sha256 } })).toBe(1);
    const cleos = await pendingOn(c, cleo);
    expect(cleos?.changes).toHaveLength(1);
    await expect(c.pendingDecide.decidePending(cleo, cleos!.id, "apply")).rejects.toMatchObject({
      code: "SHARE_DOCUMENT_UNAVAILABLE",
    });
    expect(await c.prisma.document.count({ where: { userId: cleo } })).toBe(0);
  });

  it("another member's document under the same key is not served for the pairing's person", async () => {
    const { anna, cleo, doc, storedName, shareKey, trip } = await bensRelayedDocument();
    const group = await a.prisma.trip.findUniqueOrThrow({ where: { id: trip.id } });
    // Dora, another account on A in the same group, holds a document under that key.
    const dora = await user(a, "Dora");
    const doraTrip = await a.prisma.trip.create({
      data: { userId: dora, name: "Lissabon", shareGroupId: group.shareGroupId },
    });
    const doras = await a.prisma.document.create({
      data: {
        userId: dora,
        storedName,
        originalName: "Dora.pdf",
        mimetype: "application/pdf",
        sizeBytes: doc.sizeBytes,
        sha256: doc.sha256,
        format: "pdf",
      },
    });
    await a.prisma.documentLink.create({
      data: {
        documentId: doras.id,
        tripId: doraTrip.id,
        role: "primary",
        provenance: "user",
        shareKey,
      },
    });
    expect(await a.prisma.document.count({ where: { userId: anna } })).toBe(0);
    const cleos = await pendingOn(c, cleo);
    await expect(c.pendingDecide.decidePending(cleo, cleos!.id, "apply")).rejects.toMatchObject({
      code: "SHARE_DOCUMENT_UNAVAILABLE",
    });
    expect(await c.prisma.document.count({ where: { userId: cleo } })).toBe(0);
  });
});
