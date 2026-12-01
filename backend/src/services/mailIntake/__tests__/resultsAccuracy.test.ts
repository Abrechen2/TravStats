import { describe, it, expect, beforeAll, afterAll, jest } from "@jest/globals";

import { prisma } from "../../../db";
import { Prisma } from "../../../prisma";
import { hashPassword } from "../../../utils/password";
import { encrypt } from "../../../utils/encryption";
import { createDocument } from "../../documents/documentService";
import { addLinks } from "../../documents/documentEntryLinks";
import { evaluateMessage } from "../results/evaluate";
import { reevaluateOpenResults } from "../results/reevaluate";
import { explicitTargetOf } from "../prefilter";
import { classifyKept } from "../pipeline";
import * as parseModule from "../../parsing/parseDocument";

/**
 * Accuracy of mail import results on the owner's real prod mails (rc.61): a misread year, a
 * reference that names a stay a year away, and Direct Ferries mails read as cruises.
 */
describe("mail import results — accuracy", () => {
  const prefix = `mracc-${Date.now()}`;
  let userId: string;
  let sourceId: string;
  let seq = 0;

  beforeAll(async () => {
    userId = (
      await prisma.user.create({
        data: {
          username: `${prefix}-u`,
          passwordHash: await hashPassword("password123"),
          isActive: true,
        },
      })
    ).id;
    sourceId = (
      await prisma.mailIntakeSource.create({
        data: {
          host: "93.184.216.34",
          port: 993,
          tlsMode: "tls",
          username: "me@example.org",
          passwordEncrypted: encrypt("pw"),
          folder: "TravStats",
          enabled: true,
          kind: "imap_folder",
          userId,
          authservId: "mx.test",
        },
      })
    ).id;
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    await prisma.mailIntakeSource.deleteMany({ where: { id: sourceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  async function mail(opts: {
    payload: unknown;
    domain: string;
    receivedAt: string;
    mailClass?: string;
    summary?: unknown;
    from?: string;
  }) {
    seq += 1;
    const from = opts.from ?? "service@hotel.example";
    const { document } = await createDocument({
      userId,
      buffer: Buffer.from(`From: ${from}\r\nSubject: s ${prefix}-${seq}\r\n\r\nbody ${seq}\r\n`),
      originalName: `m${seq}.eml`,
      declaredFormat: "eml",
      source: "mail",
    });
    await prisma.document.update({
      where: { id: document.id },
      data: {
        parsedDomain: opts.domain,
        parsedPayload: opts.payload as unknown as Prisma.InputJsonValue,
      },
    });
    const message = await prisma.mailIntakeMessage.create({
      data: {
        sourceId,
        userId,
        messageId: `<${prefix}-${seq}@x.example>`,
        uid: seq,
        fromAddress: from,
        subject: `s ${seq}`,
        documentId: document.id,
        status: "proposed",
        domain: opts.domain,
        mailClass: opts.mailClass ?? "booking_change",
        receivedAt: new Date(opts.receivedAt),
        ...(opts.summary ? { summary: opts.summary as Prisma.InputJsonValue } : {}),
      },
    });
    return { id: message.id, documentId: document.id };
  }

  async function stay(ref: string, checkIn: string, checkOut: string) {
    const lodging = await prisma.lodging.create({ data: { userId, name: `Hotel ${ref}` } });
    return prisma.lodgingStay.create({
      data: {
        userId,
        lodgingId: lodging.id,
        bookingReference: ref,
        checkInDate: new Date(`${checkIn}T00:00:00Z`),
        checkOutDate: new Date(`${checkOut}T00:00:00Z`),
        status: "scheduled",
      },
    });
  }

  const stayPayload = (ref: string, checkIn: string, checkOut: string) => ({
    domain: "lodging",
    candidates: [
      {
        lodging: { name: `Hotel ${ref}` },
        stay: { checkIn, checkOut, bookingReference: ref },
      },
    ],
  });

  it("a change that reads the year two years back is an unclear reading, not an update", async () => {
    await stay("5403482032", "2026-08-18", "2026-08-19");
    const m = await mail({
      domain: "lodging",
      receivedAt: "2026-08-18T13:40:00Z",
      payload: stayPayload("5403482032", "2024-08-18", "2024-08-19"),
    });
    const row = await evaluateMessage(userId, m.id);
    expect(row.state).toBe("ambiguous");
    expect(row.change).toBeNull();
    expect(row.candidates).toEqual([expect.objectContaining({ reason: "dates_implausible" })]);
  });

  it("a plausible change of the same stay is still an update (control)", async () => {
    await stay("7711223344", "2026-09-10", "2026-09-12");
    const m = await mail({
      domain: "lodging",
      receivedAt: "2026-08-18T13:40:00Z",
      payload: stayPayload("7711223344", "2026-09-11", "2026-09-13"),
    });
    const row = await evaluateMessage(userId, m.id);
    expect(row.state).toBe("update");
    expect(row.change).toMatchObject({ fields: expect.arrayContaining([expect.anything()]) });
  });

  it("a reference naming a stay a year away is not an update of that stay", async () => {
    await stay("6815831729", "2026-05-10", "2026-05-15");
    const m = await mail({
      domain: "lodging",
      receivedAt: "2025-06-05T22:59:00Z",
      payload: stayPayload("6815831729", "2025-06-08", "2025-06-13"),
    });
    const row = await evaluateMessage(userId, m.id);
    expect(row.state).toBe("ambiguous");
    expect(row.change).toBeNull();
    expect(row.candidates).toEqual([expect.objectContaining({ reason: "dates_far" })]);
  });

  it("an open result left by the old reading is evaluated again at boot; a resolved one stays", async () => {
    await stay("8800112233", "2026-08-18", "2026-08-19");
    const m = await mail({
      domain: "lodging",
      receivedAt: "2026-08-18T13:40:00Z",
      payload: stayPayload("8800112233", "2024-08-18", "2024-08-19"),
    });
    const stale = await prisma.mailImportResult.create({
      data: { userId, messageId: m.id, state: "update", kind: "lodging", evaluatedAt: new Date(0) },
    });
    const kept = await mail({
      domain: "lodging",
      receivedAt: "2026-08-18T13:40:00Z",
      payload: stayPayload("8800112233", "2024-08-18", "2024-08-19"),
    });
    const resolved = await prisma.mailImportResult.create({
      data: {
        userId,
        messageId: kept.id,
        state: "update",
        resolution: "dismiss",
        evaluatedAt: new Date(0),
      },
    });
    await reevaluateOpenResults();
    expect(
      (await prisma.mailImportResult.findUniqueOrThrow({ where: { id: stale.id } })).state
    ).toBe("ambiguous");
    expect(
      (await prisma.mailImportResult.findUniqueOrThrow({ where: { id: resolved.id } })).state
    ).toBe("update");
  });

  describe("ferries", () => {
    const ferryPayload = (ref: string, dep: string, arr: string, day: string) => ({
      domain: "ferry",
      tickets: [
        {
          operator: "Jadrolinija",
          bookingReference: ref,
          rides: [
            {
              depName: dep,
              arrName: arr,
              departureLocal: `${day}T09:00`,
              arrivalLocal: `${day}T20:00`,
            },
          ],
        },
      ],
    });

    async function crossing() {
      return prisma.ferryJourney.create({
        data: {
          userId,
          bookingReference: "DFP190736173",
          operator: "Jadrolinija",
          depStationName: "Bari – Fährterminal",
          depLat: 41.1,
          depLon: 16.87,
          arrStationName: "Dubrovnik – Fährhafen Gruž",
          arrLat: 42.66,
          arrLon: 18.09,
          departureTime: new Date("2025-10-09T09:00:00Z"),
        },
      });
    }

    it("a Direct Ferries sender is read as a ferry, never left to auto detection (cruise)", async () => {
      expect(explicitTargetOf("Direct Ferries <noreply@directferries.de>")).toBe("ferry");
      expect(explicitTargetOf("noreply@mail.directferries.com")).toBe("ferry");
      expect(explicitTargetOf("service@aida.de")).toBeNull();
      expect(explicitTargetOf(null)).toBeNull();

      const spy = jest.spyOn(parseModule, "parseDocument").mockResolvedValue({
        domain: "ferry",
        domainSource: "requested",
        body: { domain: "ferry", tickets: [{ rides: [{}] }] },
      } as unknown as Awaited<ReturnType<typeof parseModule.parseDocument>>);
      const m = await mail({ domain: "ferry", receivedAt: "2025-10-06T13:00:00Z", payload: {} });
      const raw = Buffer.from(
        "From: Direct Ferries <noreply@directferries.de>\r\nSubject: Direct Ferries Buchungsbestätigung DFP190831221\r\n\r\nHallo\r\n"
      );
      const out = await classifyKept(userId, raw, new Date(), m.documentId);
      expect(spy.mock.calls[0][0]).toMatchObject({ domain: "ferry" });
      expect(out.domain).toBe("ferry");
      spy.mockRestore();
    });

    it("a crossing already stored under the agent's reference is recorded, found by route and day", async () => {
      const journey = await crossing();
      const m = await mail({
        domain: "ferry",
        mailClass: "booking_confirmation",
        receivedAt: "2025-10-02T15:37:00Z",
        payload: ferryPayload("418897544", "Bari", "Dubrovnik", "2025-10-09"),
        from: "bookings@directferries.de",
      });
      await addLinks(userId, m.documentId, [
        { entry: { type: "ferryJourney", id: journey.id }, provenance: "parser" },
      ]);
      const row = await evaluateMessage(userId, m.id);
      expect(row.state).toBe("recorded");
      expect(row.existingEntry).toMatchObject({ id: journey.id, type: "ferryJourney" });
    });

    it("the same crossing named by the stored booking reference is recorded", async () => {
      const journey = await prisma.ferryJourney.findFirstOrThrow({
        where: { userId, bookingReference: "DFP190736173" },
      });
      const m = await mail({
        domain: "ferry",
        mailClass: "booking_confirmation",
        receivedAt: "2025-10-02T15:37:00Z",
        payload: ferryPayload("DFP190736173", "Bari", "Dubrovnik", "2025-10-09"),
        from: "bookings@directferries.de",
      });
      await addLinks(userId, m.documentId, [
        { entry: { type: "ferryJourney", id: journey.id }, provenance: "parser" },
      ]);
      expect((await evaluateMessage(userId, m.id)).state).toBe("recorded");
    });

    it("a different crossing on the same day is not matched by route", async () => {
      const m = await mail({
        domain: "ferry",
        mailClass: "booking_confirmation",
        receivedAt: "2025-10-02T15:37:00Z",
        payload: ferryPayload("ZZZ000111", "Split", "Ancona", "2025-10-09"),
        from: "bookings@directferries.de",
      });
      const row = await evaluateMessage(userId, m.id);
      // Offered as a same-day candidate at most; never taken for the stored crossing.
      expect(row.existingEntry).toBeNull();
      expect(row.state).not.toBe("recorded");
    });
  });
});
