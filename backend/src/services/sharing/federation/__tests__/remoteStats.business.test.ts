import { afterAll, beforeEach, describe, expect, it } from "@jest/globals";
import { randomUUID } from "crypto";

import { prisma } from "../../../../db";
import { createDocument } from "../../../documents/documentService";
import { entriesPage } from "../remoteStats";
import {
  makeAccount,
  wipeShareTestAccounts,
  type TestAccount,
} from "../../../../routes/__tests__/sharingFixtures";

/**
 * Owner, 2026-12-04: a business place visit names customers. A statistics viewer on another
 * server is in no share group, so neither the visit nor a document filed on it is on that wire —
 * not even counted.
 */
describe("statistics for a remote viewer leave business visits out", () => {
  let anna: TestAccount;

  beforeEach(async () => {
    await wipeShareTestAccounts();
    anna = await makeAccount("anna-stats-biz");
  });
  afterAll(async () => {
    await wipeShareTestAccounts();
    await prisma.$disconnect();
  });

  async function visit(name: string, purpose: string | null) {
    const place = await prisma.place.create({
      data: { userId: anna.id, name, category: "office", lat: 50.1, lon: 8.6 },
    });
    return prisma.placeVisit.create({
      data: { userId: anna.id, placeId: place.id, visitedAt: new Date("2025-05-03"), purpose },
    });
  }

  it("pages place visits and documents without any business visit or its document", async () => {
    await visit("Torre de Belém", "private");
    await visit("Unknown purpose", null);
    const biz = await visit("Kunde Müller GmbH", "business");
    await createDocument({
      userId: anna.id,
      buffer: Buffer.from(`%PDF-1.4\n% ${randomUUID()}\n%%EOF\n`),
      originalName: "Angebot-Mueller.pdf",
      declaredMime: "application/pdf",
      entry: { type: "placeVisit", id: biz.id },
    });

    const visits = await entriesPage(anna.id, "placeVisit", 0);
    expect(visits.total).toBe(2);
    expect(visits.entries).toHaveLength(2);
    const docs = await entriesPage(anna.id, "document", 0);
    expect(docs.total).toBe(0);
    expect(JSON.stringify([visits, docs])).not.toMatch(/Müller|Mueller/);
  });
  it("leaves out a document filed on a business visit AND on a private entry", async () => {
    const priv = await visit("Torre de Belém", "private");
    const biz = await visit("Kunde Müller GmbH", "business");
    const { document } = await createDocument({
      userId: anna.id,
      buffer: Buffer.from(`%PDF-1.4\n% ${randomUUID()}\n%%EOF\n`),
      originalName: "Angebot-Mueller.pdf",
      declaredMime: "application/pdf",
      entry: { type: "placeVisit", id: biz.id },
    });
    await prisma.documentLink.create({
      data: {
        documentId: document.id,
        userId: anna.id,
        placeVisitId: priv.id,
        role: "covers",
        provenance: "user",
      },
    });
    expect(await prisma.documentLink.count({ where: { documentId: document.id } })).toBe(2);

    const docs = await entriesPage(anna.id, "document", 0);
    expect(docs.total).toBe(0);
    expect(JSON.stringify(docs)).not.toMatch(/Mueller/);
  });
});
