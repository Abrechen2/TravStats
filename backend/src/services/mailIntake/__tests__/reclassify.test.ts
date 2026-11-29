/**
 * The startup job re-judges the pending mail proposals with the new classifier: non-booking
 * items move out of the proposals into the excluded list, reversibly, nothing deleted.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, jest } from "@jest/globals";

import { prisma } from "../../../db";
import { hashPassword } from "../../../utils/password";
import { encrypt } from "../../../utils/encryption";
import { createDocument } from "../../documents/documentService";
import { reclassifyPending } from "../reclassify";
import { listExcluded, restoreExcluded } from "../exclusions";
import { buildInbox } from "../inbox";
import { CLASSIFIER_VERSION } from "../classify/classifier";
import { buildMail } from "./helpers";

jest.mock("../../parsing/parseDocument", () => ({ parseDocument: jest.fn() }));

describe("re-classifying the pending proposals", () => {
  let userId: string;
  let sourceId: string;

  const candidate = (uid: number, from: string, subject: string, receivedAt?: Date) =>
    prisma.mailIntakeCandidate.create({
      data: { sourceId, userId, uidValidity: "1", uid, fromAddress: from, subject, receivedAt },
    });

  const proposal = async (id: string, from: string, subject: string, body: string) => {
    const raw = buildMail({ messageId: `<${id}@x>`, from, subject, body });
    const kept = await createDocument({
      userId,
      buffer: raw,
      originalName: `${id}.eml`,
      declaredFormat: "eml",
      source: "mail",
    });
    return prisma.mailIntakeMessage.create({
      data: {
        sourceId,
        userId,
        messageId: `<${id}@x>`,
        uid: 1,
        fromAddress: from.replace(/.*</, "").replace(">", ""),
        subject,
        status: "proposed",
        documentId: kept.document.id,
        summary: { found: 1 },
      },
    });
  };

  beforeAll(async () => {
    userId = (
      await prisma.user.create({
        data: { username: `mrc-${Date.now()}`, passwordHash: await hashPassword("password123") },
      })
    ).id;
  });
  beforeEach(async () => {
    await prisma.mailIntakeCandidate.deleteMany({});
    await prisma.mailIntakeMessage.deleteMany({});
    await prisma.mailIntakeSource.deleteMany({});
    await prisma.document.deleteMany({ where: { userId } });
    sourceId = (
      await prisma.mailIntakeSource.create({
        data: {
          kind: "imap_folder",
          userId,
          host: "imap.example.org",
          port: 993,
          tlsMode: "tls",
          username: "me@example.org",
          passwordEncrypted: encrypt("pw"),
          folder: "INBOX",
        },
      })
    ).id;
  });
  afterAll(async () => {
    await prisma.lodging.deleteMany({ where: { userId } });
    await prisma.mailIntakeMessage.deleteMany({});
    await prisma.document.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("moves open non-booking candidates to the excluded list and keeps the bookings", async () => {
    await candidate(1, "noreply@booking.com", "Upcoming stay at Hotel Aurora");
    await candidate(2, "noreply@booking.com", "Sie haben neue Nachrichten");
    await candidate(3, "keine-antwort@berge-meer.de", "Berge & Meer, Ihre Buchung");
    const result = await reclassifyPending();
    expect(result).toMatchObject({ candidatesJudged: 3, candidatesExcluded: 2 });
    const open = await prisma.mailIntakeCandidate.findMany({ where: { status: "open" } });
    expect(open.map((c) => c.subject)).toEqual(["Berge & Meer, Ihre Buchung"]);
    expect(await prisma.mailIntakeCandidate.count()).toBe(3);
  });

  it("leaves no unclear, non-travel or already entered candidate open after a version bump", async () => {
    const lodging = await prisma.lodging.create({
      data: { userId, name: "Hotel Aurora Lakeside", type: "hotel" },
    });
    await prisma.lodgingStay.create({
      data: { userId, lodgingId: lodging.id, checkIn: new Date("2030-10-04T00:00:00Z") },
    });
    const received = new Date("2030-09-01T10:00:00Z");
    await candidate(1, "do-not-reply@getyourguide.com", "Du brauchst unsere App", received);
    await candidate(2, "buchung@testcentre.example", "MediPrime - Buchungsbestätigung", received);
    await candidate(
      3,
      "noreply@booking.com",
      "Ihre Buchung ist bestätigt: Hotel Aurora Lakeside",
      received
    );
    await candidate(
      4,
      "noreply@booking.com",
      "Ihre Buchung ist bestätigt: Hotel Borealis",
      received
    );
    await reclassifyPending();
    const rows = await prisma.mailIntakeCandidate.findMany({ orderBy: { uid: "asc" } });
    expect(rows.map((r) => [r.status, r.classReason])).toEqual([
      ["excluded", "unclear"],
      ["excluded", "not_travel"],
      ["excluded", "already_present"],
      ["open", null],
    ]);
    await prisma.lodging.deleteMany({ where: { userId } });
  });

  it("moves a pending review-request proposal out of the inbox, reversibly, and runs once per version", async () => {
    const review = await proposal(
      "rv",
      "Hotel <noreply@hotel.example>",
      "Wie war Ihr Aufenthalt?",
      "Bewerten Sie uns."
    );
    await proposal(
      "bk",
      "Hotel <noreply@hotel.example>",
      "Ihre Buchungsbestätigung",
      "Buchungsnummer: 99812\nAnreise 12.12.2026"
    );
    const result = await reclassifyPending();
    expect(result).toMatchObject({ proposalsJudged: 2, proposalsExcluded: 1 });
    expect((await buildInbox(userId)).items.map((i) => i.subject)).toEqual([
      "Ihre Buchungsbestätigung",
    ]);
    const [item] = (await listExcluded(userId)).items;
    expect(item).toMatchObject({ id: review.id, kind: "message", mailClass: "review_request" });
    expect(await prisma.document.count({ where: { userId } })).toBe(2);

    // the second boot does nothing: every row carries the current version
    expect(await reclassifyPending()).toMatchObject({ proposalsJudged: 0, candidatesJudged: 0 });
    expect(
      (await prisma.mailIntakeMessage.findFirst({ where: { id: review.id } }))?.classifierVersion
    ).toBe(CLASSIFIER_VERSION);

    // "doch importieren" puts it back where it was
    expect(await restoreExcluded(userId, "message", review.id)).toEqual({
      jobId: null,
      status: "proposed",
    });
    expect((await buildInbox(userId)).items).toHaveLength(2);
  });
});
