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
import { personalSourceBodySchema } from "../../schemas/mailIntake";
import { callHandler } from "../../services/mailIntake/results/internalCall";
import { createFlightHandler } from "../flights/create";

/**
 * rc.59 follow-ups to the mail import results: the personal mailbox's authserv-id (auto-attach
 * could never fire for anyone, because only the instance source could carry one), its
 * suggestion from the fetched mails, and `unevaluatedCount` for "Alle auswerten (N)".
 */
describe("mail import results — authserv-id of the own mailbox and the unevaluated count", () => {
  const prefix = `mrf-${Date.now()}`;
  const API = "/api/v1/mail-intake";
  const DEP = "MQC";
  const ARR = "MQD";
  let userId: string;
  let cookie: string;
  let sourceId: string;
  let seq = 0;

  const sourceBody = {
    host: "93.184.216.34",
    port: 993,
    tlsMode: "tls",
    username: "me@example.org",
    folder: "TravStats",
    senderDomains: ["air.example"],
  };

  const flightPayload = {
    domain: "flight",
    flights: [
      {
        airline: "Test Air",
        flightNumber: "TA 200",
        departureCode: DEP,
        arrivalCode: ARR,
        departureTime: "2027-03-10T08:00",
        arrivalTime: "2027-03-10T12:00",
        bookingReference: "QFX789",
        missing: [],
      },
    ],
    parserUsed: "regex",
    ollamaAvailable: false,
    llmDisabledByAdmin: false,
    llmProvider: null,
  };

  async function mail(opts: { auth?: string | null; status?: string } = {}) {
    seq += 1;
    const auth =
      opts.auth === undefined ? "mx.mine.example; dmarc=pass header.from=air.example" : opts.auth;
    const { document } = await createDocument({
      userId,
      buffer: Buffer.from(
        `${auth ? `Authentication-Results: ${auth}\r\n` : ""}From: a@air.example\r\n` +
          `Subject: booking ${prefix}-${seq}\r\n\r\nbody ${seq}\r\n`
      ),
      originalName: `f${seq}.eml`,
      declaredFormat: "eml",
      source: "mail",
    });
    await prisma.document.update({
      where: { id: document.id },
      data: {
        parsedDomain: "flight",
        parsedPayload: flightPayload as unknown as Prisma.InputJsonValue,
      },
    });
    const message = await prisma.mailIntakeMessage.create({
      data: {
        sourceId,
        userId,
        messageId: `<${prefix}-${seq}@air.example>`,
        uid: seq,
        fromAddress: "a@air.example",
        subject: `booking ${seq}`,
        documentId: document.id,
        status: opts.status ?? "proposed",
        domain: "flight",
        mailClass: "booking_confirmation",
      },
    });
    return { id: message.id, documentId: document.id };
  }

  async function evaluate(mailIds: string[]) {
    const { jobId } = await startResultsRun(userId, { mailIds });
    for (let i = 0; i < 200; i += 1) {
      const res = await request(app)
        .get(`${API}/import-jobs/${jobId}/results`)
        .set("Cookie", cookie);
      if (res.body.run.status !== "running") return res.body.items;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("run did not finish");
  }

  const putSource = (body: object) =>
    request(app)
      .put(`${API}/source`)
      .set("Cookie", cookie)
      .send({ ...sourceBody, password: "pw", ...body });
  const storedId = async () =>
    (await prisma.mailIntakeSource.findUniqueOrThrow({ where: { id: sourceId } })).authservId;
  const suggestion = async () =>
    (await request(app).get(`${API}/source/authserv-suggestion`).set("Cookie", cookie)).body;

  beforeAll(async () => {
    const passwordHash = await hashPassword("password123");
    userId = (
      await prisma.user.create({ data: { username: `${prefix}-u`, passwordHash, isActive: true } })
    ).id;
    cookie = `auth_token=${generateToken(userId)}`;
    for (const [iata, lat, lon, tz] of [
      [DEP, 50.0, 8.5, "Europe/Berlin"],
      [ARR, 40.6, -73.7, "America/New_York"],
    ] as const) {
      await prisma.airport.deleteMany({ where: { iata } });
      await prisma.airport.create({
        data: {
          iata,
          icao: `K${iata}`,
          name: iata,
          city: iata,
          country: "XX",
          lat,
          lon,
          timezone: tz,
        },
      });
    }
    sourceId = (
      await prisma.mailIntakeSource.create({
        data: {
          ...sourceBody,
          kind: "imap_folder",
          userId,
          passwordEncrypted: encrypt("pw"),
          enabled: true,
        },
      })
    ).id;
  });

  beforeEach(async () => {
    clearRunLocks();
    await prisma.mailImportResult.deleteMany({ where: { userId } });
    await prisma.mailIntakeMessage.deleteMany({ where: { userId } });
    await prisma.mailIntakeCandidate.deleteMany({ where: { userId } });
    await prisma.flight.deleteMany({ where: { userId } });
    await prisma.mailIntakeSource.update({ where: { id: sourceId }, data: { authservId: null } });
  });

  afterAll(async () => {
    await prisma.mailIntakeSource.deleteMany({ where: { id: sourceId } });
    await prisma.user.deleteMany({ where: { id: userId } });
    await prisma.airport.deleteMany({ where: { iata: { in: [DEP, ARR] } } });
  });

  it("the personal source schema accepts an authserv-id (it was refused as an unknown key)", () => {
    expect(
      personalSourceBodySchema.safeParse({ ...sourceBody, authservId: "mx.mine.example" }).success
    ).toBe(true);
    expect(personalSourceBodySchema.safeParse({ ...sourceBody, authservId: null }).success).toBe(
      true
    );
  });

  it("saves the own mailbox's authserv-id; omitted keeps it, null clears it, another host drops it", async () => {
    const saved = await putSource({ authservId: "mx.mine.example" });
    expect(saved.status).toBe(200);
    expect(saved.body.authservId).toBe("mx.mine.example");
    expect(await storedId()).toBe("mx.mine.example");
    expect((await putSource({})).body.authservId).toBe("mx.mine.example");
    expect((await putSource({ authservId: null })).body.authservId).toBeNull();
    await putSource({ authservId: "mx.mine.example" });
    // The old provider's id names nobody on another host.
    expect(
      (await putSource({ host: "93.184.216.35", password: "pw-new" })).body.authservId
    ).toBeNull();
    await putSource({});
  });

  it("a move to another host drops the stored authserv-id even when the client re-sends it", async () => {
    await putSource({ authservId: "mx.mine.example" });
    const moved = await putSource({
      host: "93.184.216.35",
      password: "pw-new",
      authservId: "mx.mine.example",
    });
    expect(moved.body.authservId).toBeNull();
    // A deliberately different value for the new mailbox is taken.
    const other = await putSource({
      host: "93.184.216.34",
      password: "pw-new",
      authservId: "mx.other.example",
    });
    expect(other.body.authservId).toBe("mx.other.example");
    await putSource({ authservId: null });
  });

  it("auto-attach fires for the own mailbox once its authserv-id is saved", async () => {
    const created = await callHandler(createFlightHandler, {
      userId,
      body: {
        flightNumber: "TA 200",
        departure: { iata: DEP, lat: 50, lon: 8.5 },
        arrival: { iata: ARR, lat: 40.6, lon: -73.7 },
        departureLocal: "2027-03-10T08:00",
        arrivalLocal: "2027-03-10T12:00",
        bookingReference: "QFX789",
      },
    });
    const flightId = (created.body.flight as { id: string }).id;
    // Without the id: never authenticated, so the exact match only waits for the user.
    const before = await mail();
    expect((await evaluate([before.id]))[0]).toMatchObject({ state: "documentMissing" });

    expect((await putSource({ authservId: "mx.mine.example" })).status).toBe(200);
    const after = await mail();
    expect((await evaluate([after.id]))[0]).toMatchObject({
      state: "recorded",
      resolution: { action: "attach", auto: true },
    });
    expect(
      await prisma.documentLink.count({ where: { documentId: after.documentId, flightId } })
    ).toBe(1);
  });

  it("suggests the topmost authserv-id of ten agreeing mails, and never stores it", async () => {
    for (let i = 0; i < 10; i += 1) await mail();
    // A mail with no Authentication-Results says nothing either way.
    await mail({ auth: null });
    expect(await suggestion()).toEqual({
      suggestion: { authservId: "mx.mine.example", mailCount: 10 },
    });
    expect(await storedId()).toBeNull();
  });

  it("offers nothing below ten mails", async () => {
    for (let i = 0; i < 9; i += 1) await mail();
    expect(await suggestion()).toEqual({ suggestion: null });
  });

  it("offers nothing when the topmost ids disagree — one forged first header is enough", async () => {
    for (let i = 0; i < 12; i += 1) await mail();
    await mail({ auth: "forger.example; dmarc=pass header.from=air.example" });
    expect(await suggestion()).toEqual({ suggestion: null });
  });

  it("unevaluatedCount counts only mails without any result, open or resolved", async () => {
    const a = await mail();
    const b = await mail();
    await mail();
    await mail({ status: "rejected" });
    const [ra, rb] = await evaluate([a.id, b.id]);
    // One evaluated result resolved (dismissed), one left open: neither is "unevaluated".
    await request(app).post(`${API}/results/${rb.resultId}/dismiss`).set("Cookie", cookie).send({});
    const open = await request(app).get(`${API}/results`).set("Cookie", cookie);
    expect(open.status).toBe(200);
    expect(open.body.items.map((r: { resultId: string }) => r.resultId)).toEqual([ra.resultId]);
    expect(open.body.unevaluatedCount).toBe(1);
  });
});
