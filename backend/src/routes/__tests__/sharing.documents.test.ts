import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { randomUUID } from "crypto";
import fs from "fs";

import { prisma } from "../../db";
import { createDocument } from "../../services/documents/documentService";
import { documentPath, sha256Hex } from "../../services/documents/documentStore";
import { resyncLinkedTrip } from "../../services/sharing/resyncMissing";
import { decidePending } from "../../services/sharing/pending/decide";
import { writeTypePrefs } from "../../services/sharing/typePrefs";
import { isStaged, verifyAndStage } from "../../services/sharing/documents/stage";
import {
  sharedPair,
  makeAccount,
  wipeShareTestAccounts,
  type TestAccount,
} from "./sharingFixtures";

/**
 * Owner, 2026-11-29: documents travel in linked trips. A document filed with a shared entry waits
 * in the other member's inbox as a pending create; its file becomes theirs only when they confirm,
 * bounded by size, type, hash, budget and their storage quota, and withheld by "Dokumente teilen".
 */
describe("sharing — documents in linked trips", () => {
  jest.setTimeout(60_000);
  let anna: TestAccount;
  let ben: TestAccount;

  beforeEach(async () => {
    await wipeShareTestAccounts();
    anna = await makeAccount("anna-docs");
    ben = await makeAccount("ben-docs");
  });
  afterEach(() => {
    delete process.env.SHARE_DOCUMENT_QUOTA_MB;
    delete process.env.SHARE_DOCUMENT_DAILY_MB;
  });
  afterAll(async () => {
    await wipeShareTestAccounts();
    await prisma.$disconnect();
  });

  const pdf = () => Buffer.from(`%PDF-1.4\n% ${randomUUID()}\n%%EOF\n`);

  async function annasDocument(flightId: string, bytes = pdf()) {
    const { document } = await createDocument({
      userId: anna.id,
      buffer: bytes,
      originalName: "Rechnung.pdf",
      declaredMime: "application/pdf",
      entry: { type: "flight", id: flightId },
    });
    return document;
  }

  const bensPending = () =>
    prisma.sharePendingItem.findFirst({
      where: { userId: ben.id, handledAt: null },
      include: { changes: { where: { entityType: "document" } } },
    });

  it("holds a document filed with a shared flight as a pending create, and copies the file on apply", async () => {
    const pair = await sharedPair(anna, ben);
    const doc = await annasDocument(pair.full.flight.id);
    expect(await prisma.document.count({ where: { userId: ben.id } })).toBe(0);
    const item = await bensPending();
    expect(item?.changes).toHaveLength(1);
    expect(item?.changes[0].label).toBe("Rechnung.pdf");

    await decidePending(ben.id, item!.id, "apply");
    const [copy, ...more] = await prisma.document.findMany({
      where: { userId: ben.id },
      include: { links: true },
    });
    expect(more).toEqual([]);
    expect(copy.sha256).toBe(doc.sha256);
    expect(copy.source).toBe("shared");
    // Bytes identical, and filed with Ben's own copy of the flight.
    expect(sha256Hex(fs.readFileSync(documentPath(copy.storedName)))).toBe(doc.sha256);
    const bensFlight = await prisma.flight.findFirstOrThrow({
      where: { userId: ben.id, tripId: pair.memberTrip.id },
    });
    expect(copy.links).toHaveLength(1);
    expect(copy.links[0]).toMatchObject({ flightId: bensFlight.id, provenance: "shared" });
    expect(copy.links[0].shareKey).toBeTruthy();
  });

  it("drops a pending document on reject and fetches nothing", async () => {
    const pair = await sharedPair(anna, ben);
    const doc = await annasDocument(pair.full.flight.id);
    const item = await bensPending();
    await decidePending(ben.id, item!.id, "reject");
    expect(await prisma.document.count({ where: { userId: ben.id } })).toBe(0);
    expect(isStaged(ben.id, doc.sha256)).toBe(false);
  });

  it("withholds documents while 'Dokumente teilen' is off, and the resync counts them withheld", async () => {
    const pair = await sharedPair(anna, ben);
    await writeTypePrefs(prisma, ben.id, { userId: anna.id }, { documents: false });
    await annasDocument(pair.full.flight.id);
    expect(await bensPending()).toBeNull();
    const result = await resyncLinkedTrip(ben.id, pair.memberTrip.id);
    expect(result).toMatchObject({ withheld: 1 });
    expect(await bensPending()).toBeNull();
  });

  it("refuses the apply over the storage quota and writes nothing", async () => {
    const pair = await sharedPair(anna, ben);
    await annasDocument(pair.full.flight.id);
    process.env.SHARE_DOCUMENT_QUOTA_MB = "0.00001";
    const item = await bensPending();
    await expect(decidePending(ben.id, item!.id, "apply")).rejects.toMatchObject({
      statusCode: 413,
      code: "SHARE_DOCUMENT_QUOTA",
    });
    expect(await prisma.document.count({ where: { userId: ben.id } })).toBe(0);
    expect((await bensPending())?.changes).toHaveLength(1);
  });
});

describe("sharing — concurrent document confirmations share one budget", () => {
  jest.setTimeout(60_000);
  afterAll(() => {
    delete process.env.SHARE_DOCUMENT_DAILY_MB;
  });

  it("lets one of two confirmations that exceed the daily budget together pass and refuses the other", async () => {
    await wipeShareTestAccounts();
    const anna = await makeAccount("anna-budget");
    const ben = await makeAccount("ben-budget");
    const pair = await sharedPair(anna, ben);
    const file = (n: string) => Buffer.from(`%PDF-1.4\n% ${n} ${randomUUID()}\n%%EOF\n`);
    const one = file("one");
    for (const bytes of [one, file("two")])
      await createDocument({
        userId: anna.id,
        buffer: bytes,
        originalName: "Beleg.pdf",
        declaredMime: "application/pdf",
        entry: { type: "flight", id: pair.full.flight.id },
      });
    // Room for one file a day, not for two.
    process.env.SHARE_DOCUMENT_DAILY_MB = String((one.length * 1.5) / (1024 * 1024));
    const item = await prisma.sharePendingItem.findFirstOrThrow({
      where: { userId: ben.id, handledAt: null },
      include: { changes: { where: { entityType: "document" } } },
    });
    expect(item.changes).toHaveLength(2);
    const results = await Promise.allSettled(
      item.changes.map((ch) => decidePending(ben.id, item.id, "apply", [ch.id]))
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect(refused.reason).toMatchObject({ code: "SHARE_DOCUMENT_BUDGET" });
    expect(await prisma.document.count({ where: { userId: ben.id } })).toBe(1);
  });
});

describe("shared document bytes — checked before they are kept", () => {
  const facts = (bytes: Buffer, over: Record<string, unknown> = {}) => ({
    sha256: sha256Hex(bytes),
    sizeBytes: bytes.length,
    format: "pdf",
    mimetype: "application/pdf",
    originalName: "a.pdf",
    ...over,
  });
  const user = "stage-test-user";

  it("refuses a size that is not the announced one", async () => {
    const bytes = Buffer.from("%PDF-1.4\nsize\n");
    await expect(
      verifyAndStage(user, facts(bytes, { sizeBytes: bytes.length + 1 }), bytes)
    ).rejects.toMatchObject({ code: "SHARE_DOCUMENT_TOO_LARGE" });
  });

  it("refuses bytes that do not match the announced sha256", async () => {
    const bytes = Buffer.from("%PDF-1.4\nhash\n");
    await expect(
      verifyAndStage(user, facts(bytes, { sha256: "0".repeat(64) }), bytes)
    ).rejects.toMatchObject({ code: "SHARE_DOCUMENT_HASH_MISMATCH" });
    expect(isStaged(user, "0".repeat(64))).toBe(false);
  });

  it("refuses an XML that declares a DTD, and a type that is not the announced one", async () => {
    const gpx = Buffer.from('<?xml version="1.0"?><!DOCTYPE gpx [<!ENTITY x "y">]><gpx>&x;</gpx>');
    await expect(
      verifyAndStage(user, facts(gpx, { format: "gpx", mimetype: "application/gpx+xml" }), gpx)
    ).rejects.toMatchObject({ code: "SHARE_DOCUMENT_TYPE_REFUSED" });
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    await expect(verifyAndStage(user, facts(png), png)).rejects.toMatchObject({
      code: "SHARE_DOCUMENT_TYPE_REFUSED",
    });
    expect(isStaged(user, sha256Hex(gpx))).toBe(false);
  });

  it("refuses a reference that is no hex hash: nothing outside quarantine is touched", async () => {
    const bytes = Buffer.from("%PDF-1.4\npath\n");
    await expect(verifyAndStage("../../etc", facts(bytes), bytes)).rejects.toMatchObject({
      code: "SHARE_DOCUMENT_HASH_MISMATCH",
    });
  });
});
