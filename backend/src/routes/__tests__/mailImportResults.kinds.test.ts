import { describe, it, expect, beforeAll, afterAll, beforeEach } from "@jest/globals";
import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { Prisma } from "../../prisma";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";
import { encrypt } from "../../utils/encryption";
import { createDocument } from "../../services/documents/documentService";
import { clearRunLocks, startResultsRun } from "../../services/mailIntake/results/run";

/**
 * `create`, its undo and the re-check on save for the kinds beyond flight and lodging (rc.59):
 * rail, rental, cruise, ferry and place (activity). Before rc.59 none of them offered `create`.
 */
describe("mail import results — create for rail, rental, cruise, ferry and place", () => {
  const prefix = `mrk-${Date.now()}`;
  const API = "/api/v1/mail-intake";
  let userId: string;
  let cookie: string;
  let sourceId: string;
  const portIds: number[] = [];
  let seq = 0;

  const common = {
    parserUsed: "template",
    ollamaAvailable: false,
    llmDisabledByAdmin: false,
    llmProvider: null,
  };

  const station = (name: string, lat: number, lon: number) => ({
    name,
    printedName: name,
    stationId: null,
    code: null,
    lat,
    lon,
    country: "DE",
    timezone: "Europe/Berlin",
    resolved: true,
  });

  const PAYLOADS: Record<string, () => Record<string, unknown>> = {
    rail: () => ({
      domain: "rail",
      bookings: [
        {
          bookingReference: "RLQ12345",
          travelClass: "second",
          tariff: "Flexpreis",
          price: 49.9,
          currency: "EUR",
          operator: "DB",
          source: "db-confirmation",
          legs: [
            {
              depStationName: "Mrk Nord",
              arrStationName: "Mrk Süd",
              departureLocal: "2027-04-01T08:00",
              arrivalLocal: "2027-04-01T10:00",
              trainCategory: "ICE",
              trainNumber: "571",
              coach: "7",
              seat: "45",
              direction: null,
              departureStation: station("Mrk Nord", 50.11, 8.66),
              arrivalStation: station("Mrk Süd", 48.14, 11.56),
              duplicateOf: null,
              possibleDuplicateOf: null,
            },
          ],
        },
      ],
      ...common,
    }),
    rental: () => ({
      domain: "rental",
      candidates: [
        {
          kind: "confirmation",
          action: "create",
          declineCode: null,
          existingId: null,
          parserTemplate: "test",
          input: {
            provider: "Mrk Cars",
            confirmationNumber: "RNT98765",
            pickupStation: { name: "Mrk Airport", lat: 50.03, lon: 8.57, country: "DE" },
            returnStation: null,
            pickupLocal: "2027-05-02T09:00",
            returnLocal: "2027-05-06T18:00",
          },
          stations: {
            pickup: { status: "geocoded", place: {} },
            return: { status: "geocoded", place: {} },
          },
          invoice: null,
          cancellationFee: null,
          confirmationNumber: "RNT98765",
          provider: "Mrk Cars",
          mailSentAt: null,
        },
      ],
      ...common,
    }),
    cruise: () => ({
      domain: "cruise",
      cruises: [
        {
          input: {
            shipNameOverride: "Mrk Star",
            cruiseLine: "Mrk Line",
            startDate: "2027-06-01",
            endDate: "2027-06-08",
            bookingReference: "CRZ55555",
            stops: [],
          },
          shipMatched: false,
          unmatchedPorts: [],
          flights: [],
        },
      ],
      ...common,
    }),
    ferry: () => ({
      domain: "ferry",
      tickets: [
        {
          domain: "ferry",
          operator: "Mrk Ferries",
          bookingReference: "FRY44444",
          price: 80,
          currency: "EUR",
          rides: [
            {
              depName: `${prefix} Port A`,
              arrName: `${prefix} Port B`,
              departureLocal: "2027-07-01T09:00",
              arrivalLocal: "2027-07-01T13:00",
              lineName: null,
              vesselName: "Mrk Voyager",
            },
          ],
          templateId: "ferry:test",
          source: "repository",
        },
      ],
      ...common,
    }),
    place: () => ({
      domain: "place",
      candidates: [
        {
          sourceRowIndex: 0,
          name: `${prefix} Museum`,
          lat: 48.137,
          lon: 11.575,
          visitedAt: "2026-05-01",
        },
      ],
      templateId: "place:test",
      ...common,
    }),
  };

  const ENTRY_TYPE: Record<string, string> = {
    rail: "railJourney",
    rental: "rentalBooking",
    cruise: "cruise",
    ferry: "ferryJourney",
    place: "placeVisit",
  };

  const entryCount = (kind: string): Promise<number> => {
    const where = { userId };
    switch (kind) {
      case "rail":
        return prisma.railJourney.count({ where });
      case "rental":
        return prisma.rentalBooking.count({ where });
      case "cruise":
        return prisma.cruise.count({ where });
      case "ferry":
        return prisma.ferryJourney.count({ where });
      default:
        return prisma.placeVisit.count({ where });
    }
  };

  async function mail(kind: string, payload: unknown = PAYLOADS[kind]()) {
    seq += 1;
    const { document } = await createDocument({
      userId,
      buffer: Buffer.from(
        `From: a@mrk.example\r\nSubject: ${prefix}-${seq}\r\n\r\nbody ${seq}\r\n`
      ),
      originalName: `k${seq}.eml`,
      declaredFormat: "eml",
      source: "mail",
    });
    await prisma.document.update({
      where: { id: document.id },
      data: { parsedDomain: kind, parsedPayload: payload as Prisma.InputJsonValue },
    });
    const message = await prisma.mailIntakeMessage.create({
      data: {
        sourceId,
        userId,
        messageId: `<${prefix}-${seq}@mrk.example>`,
        uid: seq,
        fromAddress: "a@mrk.example",
        subject: `booking ${seq}`,
        documentId: document.id,
        status: "proposed",
        domain: kind,
        mailClass: "booking_confirmation",
      },
    });
    return { id: message.id, documentId: document.id };
  }

  /** Evaluates the mails in one run and answers their results, in the order given. */
  async function evaluate(mailIds: string[]) {
    const { jobId } = await startResultsRun(userId, { mailIds });
    for (let i = 0; i < 200; i += 1) {
      const res = await request(app)
        .get(`${API}/import-jobs/${jobId}/results`)
        .set("Cookie", cookie);
      if (res.body.run.status !== "running") {
        return mailIds.map((id) => res.body.items.find((r: { mailId: string }) => r.mailId === id));
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("run did not finish");
  }

  const act = (resultId: string, action: string, body: object = {}) =>
    request(app).post(`${API}/results/${resultId}/${action}`).set("Cookie", cookie).send(body);

  beforeAll(async () => {
    const passwordHash = await hashPassword("password123");
    userId = (
      await prisma.user.create({ data: { username: `${prefix}-u`, passwordHash, isActive: true } })
    ).id;
    cookie = `auth_token=${generateToken(userId)}`;
    sourceId = (
      await prisma.mailIntakeSource.create({
        data: {
          kind: "imap_folder",
          userId,
          host: "93.184.216.34",
          port: 993,
          tlsMode: "tls",
          username: "me@example.org",
          passwordEncrypted: encrypt("pw"),
          folder: "TravStats",
          enabled: true,
        },
      })
    ).id;
    // The ferry ports the tickets name, in the port catalogue (a ticket names ports by name only).
    for (const [name, lat, lon] of [
      [`${prefix} Port A`, 54.18, 12.08],
      [`${prefix} Port B`, 55.56, 12.97],
    ] as const) {
      portIds.push((await prisma.port.create({ data: { name, lat, lon, isUserAdded: true } })).id);
    }
  });

  beforeEach(async () => {
    clearRunLocks();
    await prisma.mailImportResult.deleteMany({ where: { userId } });
    await prisma.railJourney.deleteMany({ where: { userId } });
    await prisma.rentalBooking.deleteMany({ where: { userId } });
    await prisma.cruise.deleteMany({ where: { userId } });
    await prisma.ferryJourney.deleteMany({ where: { userId } });
    await prisma.place.deleteMany({ where: { userId } });
  });

  afterAll(async () => {
    await prisma.mailIntakeSource.deleteMany({ where: { id: sourceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.port.deleteMany({ where: { id: { in: portIds } } });
  });

  for (const kind of ["rail", "rental", "cruise", "ferry", "place"]) {
    it(`${kind}: create makes the entry with the original filed, and undo removes it`, async () => {
      const m = await mail(kind);
      const [result] = await evaluate([m.id]);
      expect(result).toMatchObject({ state: "new", kind });
      expect(result.allowedActions).toContain("create");

      const created = await act(result.resultId, "create");
      expect(created.status).toBe(200);
      expect(created.body.entry).toMatchObject({ type: ENTRY_TYPE[kind], id: expect.any(String) });
      expect(created.body.result).toMatchObject({
        state: "recorded",
        resolution: { action: "create" },
      });
      expect(await entryCount(kind)).toBe(1);
      const link = await prisma.documentLink.findFirst({ where: { documentId: m.documentId } });
      expect(link).not.toBeNull();

      const undo = await request(app)
        .post(`${API}/results/undo`)
        .set("Cookie", cookie)
        .send({ undoToken: created.body.undoToken });
      expect(undo.status).toBe(200);
      expect(undo.body.result).toMatchObject({ state: "new", resolution: null });
      expect(await entryCount(kind)).toBe(0);
    });

    it(`${kind}: the re-check on save answers ALREADY_RECORDED instead of a second entry`, async () => {
      const first = await mail(kind);
      const second = await mail(kind);
      const [a, b] = await evaluate([first.id, second.id]);
      expect(a.state).toBe("new");
      expect(b.state).toBe("new");
      const made = await act(a.resultId, "create");
      expect(made.status).toBe(200);

      const twice = await act(b.resultId, "create");
      expect(twice.status).toBe(409);
      expect(twice.body).toMatchObject({
        code: "ALREADY_RECORDED",
        entry: { type: ENTRY_TYPE[kind], id: made.body.entry.id },
      });
      expect(await entryCount(kind)).toBe(1);
    });
  }

  it("place: undo deletes nothing once another visit was added to the created place", async () => {
    const [a] = await evaluate([(await mail("place")).id]);
    const made = await act(a.resultId, "create");
    const placeId = made.body.entry.parentId as string;
    await prisma.placeVisit.create({
      data: { userId, placeId, visitedAt: new Date("2026-06-01T10:00:00Z"), orderIdx: 1 },
    });
    const undo = await request(app)
      .post(`${API}/results/undo`)
      .set("Cookie", cookie)
      .send({ undoToken: made.body.undoToken });
    expect(undo.status).toBe(409);
    expect(undo.body.code).toBe("MAIL_UNDO_STALE");
    expect(await prisma.placeVisit.count({ where: { placeId } })).toBe(2);
  });

  it("rail: a ticket station without a position is left to the import dialog, nothing is written", async () => {
    const payload = PAYLOADS.rail();
    const booking = (payload.bookings as Array<{ legs: Array<Record<string, unknown>> }>)[0];
    booking.legs[0].arrivalStation = { ...station("Mrk Süd", 0, 0), lat: null, lon: null };
    const [result] = await evaluate([(await mail("rail", payload)).id]);
    const answer = await act(result.resultId, "create");
    expect(answer.status).toBe(409);
    expect(answer.body.code).toBe("MAIL_RESULT_ACTION_NOT_ALLOWED");
    expect(await entryCount("rail")).toBe(0);
  });

  it("rail: a cancellation mail sets the journey cancelled, and undo restores it", async () => {
    const first = await mail("rail");
    const [a] = await evaluate([first.id]);
    const made = await act(a.resultId, "create");
    const journeyId = made.body.entry.id as string;

    const cancel = await mail("rail");
    await prisma.mailIntakeMessage.update({
      where: { id: cancel.id },
      data: { mailClass: "booking_cancellation" },
    });
    const [c] = await evaluate([cancel.id]);
    expect(c).toMatchObject({ state: "cancellation", change: { target: { id: journeyId } } });
    expect(c.allowedActions).toContain("applyCancellation");
    const applied = await act(c.resultId, "apply-cancellation");
    expect(applied.status).toBe(200);
    expect((await prisma.railJourney.findUniqueOrThrow({ where: { id: journeyId } })).status).toBe(
      "cancelled"
    );
    const undo = await request(app)
      .post(`${API}/results/undo`)
      .set("Cookie", cookie)
      .send({ undoToken: applied.body.undoToken });
    expect(undo.status).toBe(200);
    expect((await prisma.railJourney.findUniqueOrThrow({ where: { id: journeyId } })).status).toBe(
      "scheduled"
    );
  });

  it("rental: a change mail writes the new return time onto the booking", async () => {
    const [a] = await evaluate([(await mail("rental")).id]);
    const made = await act(a.resultId, "create");
    const rentalId = made.body.entry.id as string;

    const payload = PAYLOADS.rental();
    const candidate = (payload.candidates as Array<{ input: Record<string, unknown> }>)[0];
    candidate.input.returnLocal = "2027-05-07T12:00";
    const change = await mail("rental", payload);
    await prisma.mailIntakeMessage.update({
      where: { id: change.id },
      data: { mailClass: "booking_change" },
    });
    const [c] = await evaluate([change.id]);
    expect(c).toMatchObject({
      state: "update",
      change: {
        fields: [{ field: "returnLocal", before: "2027-05-06T18:00", after: "2027-05-07T12:00" }],
      },
    });
    const applied = await act(c.resultId, "apply-update");
    expect(applied.status).toBe(200);
    const stored = await prisma.rentalBooking.findUniqueOrThrow({ where: { id: rentalId } });
    expect(stored.returnTime.toISOString()).toBe("2027-05-07T10:00:00.000Z");
  });
});
