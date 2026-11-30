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
import { FakeMailbox } from "../../services/mailIntake/__tests__/helpers";
import { callHandler } from "../../services/mailIntake/results/internalCall";
import { createFlightHandler } from "../flights/create";

/**
 * Mail import results (spec docs/superpowers/specs/2026-11-30-mail-import-results.md). The mails
 * are put in place as the intake leaves them — a kept original with the parser's body — so the
 * evaluation, the actions and their undo are tested without a language model.
 */
describe("mail import results", () => {
  const prefix = `mres-${Date.now()}`;
  const API = "/api/v1/mail-intake";
  const DEP = "MQA";
  const ARR = "MQB";
  let userId: string;
  let otherId: string;
  let cookie: string;
  let sourceId: string;
  let instanceSourceId: string;
  let seq = 0;

  const flightPayload = (
    opts: { ref?: string; day?: string; number?: string; time?: string } = {}
  ) => ({
    domain: "flight",
    flights: [
      {
        airline: "Test Air",
        flightNumber: opts.number ?? "TA 100",
        departureCode: DEP,
        arrivalCode: ARR,
        departureTime: `${opts.day ?? "2027-03-10"}T${opts.time ?? "08:00"}`,
        arrivalTime: `${opts.day ?? "2027-03-10"}T12:00`,
        bookingReference: opts.ref ?? "QZX123",
        missing: [],
      },
    ],
    parserUsed: "regex",
    ollamaAvailable: false,
    llmDisabledByAdmin: false,
    llmProvider: null,
  });

  async function mail(opts: {
    payload?: unknown;
    status?: string;
    reason?: string | null;
    mailClass?: string;
    source?: string;
    /** The Authentication-Results header of the kept mail; default a DMARC pass for its From. */
    auth?: string | null;
    /** Further Authentication-Results headers below the first (as a sender could add them). */
    lowerAuth?: string[];
    from?: string;
  }): Promise<{ id: string; documentId: string }> {
    seq += 1;
    const from = opts.from ?? "a@air.example";
    const auth =
      opts.auth === undefined ? `mx.test; dmarc=pass header.from=${from.split("@")[1]}` : opts.auth;
    const { document } = await createDocument({
      userId,
      buffer: Buffer.from(
        `${auth ? `Authentication-Results: ${auth}\r\n` : ""}` +
          (opts.lowerAuth ?? []).map((h) => `Authentication-Results: ${h}\r\n`).join("") +
          `From: ${from}\r\n` +
          `Subject: booking ${prefix}-${seq}\r\n\r\nbody ${seq}\r\n`
      ),
      originalName: `m${seq}.eml`,
      declaredFormat: "eml",
      source: "mail",
    });
    await prisma.document.update({
      where: { id: document.id },
      data: {
        parsedDomain: "flight",
        parsedPayload: (opts.payload ?? flightPayload()) as unknown as Prisma.InputJsonValue,
      },
    });
    const message = await prisma.mailIntakeMessage.create({
      data: {
        sourceId: opts.source ?? sourceId,
        userId,
        messageId: `<${prefix}-${seq}@air.example>`,
        uid: seq,
        fromAddress: from,
        subject: `booking ${seq}`,
        documentId: document.id,
        status: opts.status ?? "proposed",
        reason: opts.reason ?? null,
        domain: "flight",
        mailClass: opts.mailClass ?? "booking_confirmation",
      },
    });
    return { id: message.id, documentId: document.id };
  }

  async function flight(
    opts: { ref?: string; day?: string; number?: string } = {}
  ): Promise<string> {
    // The create handler itself, past the route's rate limiter (this suite makes many flights).
    const res = await callHandler(createFlightHandler, {
      userId,
      body: {
        flightNumber: opts.number ?? "TA 100",
        departure: { iata: DEP, lat: 50, lon: 8.5 },
        arrival: { iata: ARR, lat: 40.6, lon: -73.7 },
        departureLocal: `${opts.day ?? "2027-03-10"}T08:00`,
        arrivalLocal: `${opts.day ?? "2027-03-10"}T12:00`,
        bookingReference: opts.ref ?? "QZX123",
      },
    });
    expect(res.status).toBe(201);
    return (res.body.flight as { id: string }).id;
  }

  /** Starts a run and waits until it finished; answers its results. */
  let routeStarts = 0;
  async function run(body: { mailIds?: string[] }) {
    // The first runs go through the route; the rest start in-process, past its rate limiter.
    routeStarts += 1;
    const jobId =
      routeStarts <= 5
        ? (await request(app).post(`${API}/import-jobs`).set("Cookie", cookie).send(body)).body
            .jobId
        : (await startResultsRun(userId, body)).jobId;
    expect(jobId).toEqual(expect.any(String));
    for (let i = 0; i < 100; i += 1) {
      const res = await request(app)
        .get(`${API}/import-jobs/${jobId}/results`)
        .set("Cookie", cookie);
      if (res.body.run.status !== "running") return { jobId, ...res.body };
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error("run did not finish");
  }

  async function single(mailId: string) {
    const answer = await run({ mailIds: [mailId] });
    expect(answer.items).toHaveLength(1);
    return answer.items[0];
  }

  const linked = (documentId: string, flightId: string) =>
    prisma.documentLink.count({ where: { documentId, flightId } });

  beforeAll(async () => {
    const passwordHash = await hashPassword("password123");
    userId = (
      await prisma.user.create({ data: { username: `${prefix}-u`, passwordHash, isActive: true } })
    ).id;
    otherId = (
      await prisma.user.create({ data: { username: `${prefix}-o`, passwordHash, isActive: true } })
    ).id;
    cookie = `auth_token=${generateToken(userId)}`;
    for (const [iata, name, lat, lon, tz] of [
      [DEP, "Mres Test One", 50.0, 8.5, "Europe/Berlin"],
      [ARR, "Mres Test Two", 40.6, -73.7, "America/New_York"],
    ] as const) {
      await prisma.airport.deleteMany({ where: { iata } });
      await prisma.airport.create({
        data: { iata, icao: `K${iata}`, name, city: name, country: "XX", lat, lon, timezone: tz },
      });
    }
    const common = {
      host: "93.184.216.34",
      port: 993,
      tlsMode: "tls",
      username: "me@example.org",
      passwordEncrypted: encrypt("pw"),
      folder: "TravStats",
      enabled: true,
    };
    // The sender catalogue knows air.example as a booking provider for this mailbox.
    sourceId = (
      await prisma.mailIntakeSource.create({
        data: {
          ...common,
          kind: "imap_folder",
          userId,
          senderDomains: ["air.example"],
          // The receiving provider's authserv-id: only its topmost header counts.
          authservId: "mx.test",
        },
      })
    ).id;
    instanceSourceId = (
      await prisma.mailIntakeSource.create({
        data: { ...common, kind: "instance_mailbox", userId: null },
      })
    ).id;
  });

  beforeEach(async () => {
    clearRunLocks();
    await prisma.mailImportResult.deleteMany({ where: { userId } });
    await prisma.flight.deleteMany({ where: { userId } });
    await prisma.userSettings.deleteMany({ where: { userId } });
  });

  afterAll(async () => {
    await prisma.mailIntakeSource.deleteMany({
      where: { id: { in: [sourceId, instanceSourceId] } },
    });
    await prisma.user.deleteMany({ where: { id: { in: [userId, otherId] } } });
    await prisma.airport.deleteMany({ where: { iata: { in: [DEP, ARR] } } });
  });

  it("auto-attaches an exact match (reference AND day) from the own mailbox as recorded, with undo", async () => {
    const flightId = await flight();
    const m = await mail({});
    const result = await single(m.id);
    expect(result).toMatchObject({
      state: "recorded",
      kind: "flight",
      startDate: "2027-03-10",
      label: `${DEP} → ${ARR}`,
      bookingReference: "QZX123",
      existingEntry: { type: "flight", id: flightId },
      resolution: { action: "attach", auto: true },
      allowedActions: [],
    });
    expect(await linked(m.documentId, flightId)).toBe(1);
    // It adds the document only: the flight's own data is untouched.
    const stored = await prisma.flight.findUniqueOrThrow({ where: { id: flightId } });
    expect(stored.flightNumber).toBe("TA100");

    const undo = await request(app)
      .post(`${API}/results/undo`)
      .set("Cookie", cookie)
      .send({ undoToken: result.resolution.undoToken });
    expect(undo.status).toBe(200);
    expect(undo.body.result).toMatchObject({ state: "documentMissing", resolution: null });
    expect(undo.body.result.allowedActions).toEqual(["attach", "dismiss"]);
    expect(await linked(m.documentId, flightId)).toBe(0);
    // A used token is gone.
    const again = await request(app)
      .post(`${API}/results/undo`)
      .set("Cookie", cookie)
      .send({ undoToken: result.resolution.undoToken });
    expect(again.body.code).toBe("MAIL_UNDO_NOT_FOUND");
  });

  it("does not auto-attach when the reference matches but the day does not", async () => {
    const flightId = await flight({ day: "2027-03-11" });
    const m = await mail({});
    const result = await single(m.id);
    expect(result).toMatchObject({ state: "documentMissing", resolution: null });
    expect(await linked(m.documentId, flightId)).toBe(0);
  });

  it("does not auto-attach with mailAutoAttachExact off, and the setting round-trips", async () => {
    const put = await request(app)
      .put("/api/v1/settings")
      .set("Cookie", cookie)
      .send({ mailAutoAttachExact: false });
    expect(put.status).toBe(200);
    const get = await request(app).get("/api/v1/settings").set("Cookie", cookie);
    expect(get.body.mailAutoAttachExact).toBe(false);
    const flightId = await flight();
    const m = await mail({});
    expect(await single(m.id)).toMatchObject({ state: "documentMissing", resolution: null });
    expect(await linked(m.documentId, flightId)).toBe(0);
  });

  it("never auto-attaches a mail that came through the instance mailbox", async () => {
    const flightId = await flight();
    const m = await mail({ source: instanceSourceId });
    expect(await single(m.id)).toMatchObject({ state: "documentMissing" });
    expect(await linked(m.documentId, flightId)).toBe(0);
  });

  it("attach files the original and repeating it answers the same undo token", async () => {
    await prisma.userSettings.create({ data: { userId, data: { mailAutoAttachExact: false } } });
    const flightId = await flight();
    const m = await mail({});
    const result = await single(m.id);
    const first = await request(app)
      .post(`${API}/results/${result.resultId}/attach`)
      .set("Cookie", cookie)
      .send({});
    expect(first.status).toBe(200);
    expect(first.body.entry).toEqual({ type: "flight", id: flightId, label: expect.any(String) });
    const second = await request(app)
      .post(`${API}/results/${result.resultId}/attach`)
      .set("Cookie", cookie)
      .send({});
    expect(second.body.undoToken).toBe(first.body.undoToken);
    expect(await linked(m.documentId, flightId)).toBe(1);
    const other = await request(app)
      .post(`${API}/results/${result.resultId}/dismiss`)
      .set("Cookie", cookie)
      .send({});
    expect(other.status).toBe(409);
    expect(other.body.code).toBe("MAIL_RESULT_RESOLVED");
  });

  it("a new booking is created once, the original filed with it, and undo removes it", async () => {
    const m = await mail({ payload: flightPayload({ ref: "NEWREF1" }) });
    const result = await single(m.id);
    expect(result).toMatchObject({ state: "new", existingEntry: null, candidates: [] });
    expect(result.allowedActions).toEqual(["create", "assign", "dismiss"]);
    const created = await request(app)
      .post(`${API}/results/${result.resultId}/create`)
      .set("Cookie", cookie)
      .send({});
    expect(created.status).toBe(200);
    expect(created.body.result.state).toBe("recorded");
    const flightId = created.body.entry.id as string;
    expect(await linked(m.documentId, flightId)).toBe(1);
    // A double tap: the same answer, still one flight.
    const repeat = await request(app)
      .post(`${API}/results/${result.resultId}/create`)
      .set("Cookie", cookie)
      .send({});
    expect(repeat.body.entry.id).toBe(flightId);
    expect(await prisma.flight.count({ where: { userId } })).toBe(1);

    const undo = await request(app)
      .post(`${API}/results/undo`)
      .set("Cookie", cookie)
      .send({ undoToken: created.body.undoToken });
    expect(undo.status).toBe(200);
    expect(undo.body.result.state).toBe("new");
    expect(await prisma.flight.count({ where: { userId } })).toBe(0);
  });

  it("create puts the entry on a new trip when asked", async () => {
    const m = await mail({ payload: flightPayload({ ref: "TRIPREF1" }) });
    const result = await single(m.id);
    const created = await request(app)
      .post(`${API}/results/${result.resultId}/create`)
      .set("Cookie", cookie)
      .send({ newTrip: { name: `${prefix} trip` } });
    expect(created.status).toBe(200);
    const stored = await prisma.flight.findUniqueOrThrow({ where: { id: created.body.entry.id } });
    const trip = await prisma.trip.findUniqueOrThrow({ where: { id: stored.tripId! } });
    expect(trip.name).toBe(`${prefix} trip`);
    await prisma.flight.deleteMany({ where: { userId } });
    await prisma.trip.delete({ where: { id: trip.id } });
  });

  it("create re-checks on save: a booking recorded since answers ALREADY_RECORDED and creates nothing", async () => {
    const m = await mail({ payload: flightPayload({ ref: "LATEREF" }) });
    const result = await single(m.id);
    expect(result.state).toBe("new");
    const flightId = await flight({ ref: "LATEREF" });
    const res = await request(app)
      .post(`${API}/results/${result.resultId}/create`)
      .set("Cookie", cookie)
      .send({});
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({
      code: "ALREADY_RECORDED",
      entry: { type: "flight", id: flightId },
    });
    expect(await prisma.flight.count({ where: { userId } })).toBe(1);
    const view = await request(app).get(`${API}/results/${result.resultId}`).set("Cookie", cookie);
    expect(view.body.result.state).toBe("documentMissing");
  });

  it("ambiguous: a same-day flight without the reference is a candidate, and assign files the mail with it", async () => {
    const flightId = await flight({ ref: "OTHER99" });
    const m = await mail({ payload: flightPayload({ ref: "UNKNOWN7" }) });
    const result = await single(m.id);
    expect(result.state).toBe("ambiguous");
    expect(result.candidates).toEqual([
      expect.objectContaining({ type: "flight", id: flightId, reason: "same_flight_number" }),
    ]);
    const assign = await request(app)
      .post(`${API}/results/${result.resultId}/assign`)
      .set("Cookie", cookie)
      .send({ entryId: flightId });
    expect(assign.status).toBe(200);
    expect(await linked(m.documentId, flightId)).toBe(1);
    const undo = await request(app)
      .post(`${API}/results/undo`)
      .set("Cookie", cookie)
      .send({ undoToken: assign.body.undoToken });
    expect(undo.body.result.state).toBe("ambiguous");
    expect(await linked(m.documentId, flightId)).toBe(0);
  });

  it("assign refuses an entry of another account", async () => {
    const m = await mail({ payload: flightPayload({ ref: "NOPE123" }) });
    const result = await single(m.id);
    const res = await request(app)
      .post(`${API}/results/${result.resultId}/assign`)
      .set("Cookie", cookie)
      .send({ entryId: "00000000-0000-4000-8000-000000000000" });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("MAIL_RESULT_ENTRY_NOT_FOUND");
  });

  it("update: a change mail names the changed field, apply-update writes it, undo restores it", async () => {
    const flightId = await flight();
    const m = await mail({
      payload: flightPayload({ time: "09:30" }),
      mailClass: "booking_change",
    });
    const result = await single(m.id);
    expect(result).toMatchObject({
      state: "update",
      change: {
        intent: "change",
        target: { type: "flight", id: flightId },
        fields: [
          { field: "departureLocal", before: "2027-03-10T08:00", after: "2027-03-10T09:30" },
        ],
        summary: "2027-03-10T08:00 → 2027-03-10T09:30",
      },
    });
    expect(result.allowedActions).toEqual(["applyUpdate", "attach", "dismiss"]);
    const apply = await request(app)
      .post(`${API}/results/${result.resultId}/apply-update`)
      .set("Cookie", cookie)
      .send({});
    expect(apply.status).toBe(200);
    const changed = await prisma.flight.findUniqueOrThrow({ where: { id: flightId } });
    expect(changed.departureTime?.toISOString()).toBe("2027-03-10T08:30:00.000Z");
    expect(await linked(m.documentId, flightId)).toBe(1);
    await request(app)
      .post(`${API}/results/undo`)
      .set("Cookie", cookie)
      .send({ undoToken: apply.body.undoToken });
    const back = await prisma.flight.findUniqueOrThrow({ where: { id: flightId } });
    expect(back.departureTime?.toISOString()).toBe("2027-03-10T07:00:00.000Z");
    expect(await linked(m.documentId, flightId)).toBe(0);
  });

  it("cancellation: apply-cancellation cancels the matched entry and undo restores its status", async () => {
    const flightId = await flight();
    const before = (await prisma.flight.findUniqueOrThrow({ where: { id: flightId } })).status;
    const m = await mail({ mailClass: "booking_cancellation" });
    const result = await single(m.id);
    expect(result).toMatchObject({
      state: "cancellation",
      change: { intent: "cancellation", fields: [{ field: "status", before, after: "cancelled" }] },
    });
    const apply = await request(app)
      .post(`${API}/results/${result.resultId}/apply-cancellation`)
      .set("Cookie", cookie)
      .send({});
    expect(apply.status).toBe(200);
    expect((await prisma.flight.findUniqueOrThrow({ where: { id: flightId } })).status).toBe(
      "cancelled"
    );
    await request(app)
      .post(`${API}/results/undo`)
      .set("Cookie", cookie)
      .send({ undoToken: apply.body.undoToken });
    expect((await prisma.flight.findUniqueOrThrow({ where: { id: flightId } })).status).toBe(
      before
    );
  });

  it("nothingFound and error carry their reason and the retry the state allows", async () => {
    const nothing = await mail({
      status: "nothing",
      reason: "nothing_found",
      payload: { domain: "flight", flights: [] },
    });
    const failed = await mail({ status: "failed", reason: "parser_timeout" });
    const answer = await run({ mailIds: [nothing.id, failed.id] });
    const byMail = new Map(answer.items.map((i: { mailId: string }) => [i.mailId, i]));
    expect(byMail.get(nothing.id)).toMatchObject({
      state: "nothingFound",
      allowedActions: ["retry", "dismiss"],
    });
    expect(byMail.get(failed.id)).toMatchObject({
      state: "error",
      error: { code: "parser_timeout", retryable: true },
      allowedActions: ["retry", "dismiss"],
    });
    // An action the state does not offer is refused.
    const res = await request(app)
      .post(`${API}/results/${(byMail.get(nothing.id) as { resultId: string }).resultId}/create`)
      .set("Cookie", cookie)
      .send({});
    expect(res.body.code).toBe("MAIL_RESULT_ACTION_NOT_ALLOWED");
  });

  it("counts progress in mails, pages results as they finish, and reports the job kind", async () => {
    const a = await mail({ payload: flightPayload({ ref: "PAGEA11" }) });
    const b = await mail({ payload: flightPayload({ ref: "PAGEB22" }) });
    const answer = await run({ mailIds: [a.id, b.id] });
    expect(answer.run).toMatchObject({ status: "succeeded", done: 2, total: 2 });
    const firstPage = await request(app)
      .get(`${API}/import-jobs/${answer.jobId}/results?limit=1`)
      .set("Cookie", cookie);
    expect(firstPage.body.items).toHaveLength(1);
    const next = await request(app)
      .get(`${API}/import-jobs/${answer.jobId}/results?limit=1&cursor=${firstPage.body.nextCursor}`)
      .set("Cookie", cookie);
    expect(next.body.items).toHaveLength(1);
    expect(next.body.items[0].resultId).not.toBe(firstPage.body.items[0].resultId);
    const job = await request(app).get(`/api/v1/jobs/${answer.jobId}`).set("Cookie", cookie);
    expect(job.body.data).toMatchObject({
      kind: "mailIntake.results",
      progress: { done: 2, total: 2 },
    });
    // Another account sees no such run.
    const stranger = await request(app)
      .get(`${API}/import-jobs/${answer.jobId}/results`)
      .set("Cookie", `auth_token=${generateToken(otherId)}`);
    expect(stranger.body.code).toBe("MAIL_IMPORT_RUN_NOT_FOUND");
  });

  it("dismiss hides the result from the open list and undo brings it back", async () => {
    const m = await mail({ payload: flightPayload({ ref: "DISMISS1" }) });
    const result = await single(m.id);
    const open = async () =>
      (await request(app).get(`${API}/results`).set("Cookie", cookie)).body.items.map(
        (i: { resultId: string }) => i.resultId
      );
    expect(await open()).toContain(result.resultId);
    const dismissed = await request(app)
      .post(`${API}/results/${result.resultId}/dismiss`)
      .set("Cookie", cookie)
      .send({ reason: "not_mine" });
    expect(dismissed.status).toBe(200);
    expect(await open()).not.toContain(result.resultId);
    expect(
      (await prisma.mailIntakeMessage.findUniqueOrThrow({ where: { id: m.id } })).dismissedAt
    ).not.toBeNull();
    await request(app)
      .post(`${API}/results/undo`)
      .set("Cookie", cookie)
      .send({ undoToken: dismissed.body.undoToken });
    expect(await open()).toContain(result.resultId);
  });

  it("a run with nothing of the account's to read is refused", async () => {
    const res = await request(app)
      .post(`${API}/import-jobs`)
      .set("Cookie", cookie)
      .send({ mailIds: ["00000000-0000-4000-8000-000000000000"] });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe("MAIL_RESULT_NOTHING_TO_DO");
  });
  it("a scan candidate whose mail is gone becomes an error result tied to the candidate", async () => {
    const candidate = await prisma.mailIntakeCandidate.create({
      data: {
        sourceId,
        userId,
        uidValidity: "1000",
        uid: 9999,
        subject: "Ihre Buchung",
        status: "open",
      },
    });
    const box = new FakeMailbox();
    const { jobId } = await startResultsRun(userId, { candidateIds: [candidate.id] }, box);
    for (let i = 0; i < 100; i += 1) {
      const runRow = await prisma.mailImportRun.findUniqueOrThrow({ where: { id: jobId } });
      if (runRow.status !== "running") break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const res = await request(app).get(`${API}/import-jobs/${jobId}/results`).set("Cookie", cookie);
    expect(res.body.run).toMatchObject({ status: "succeeded", done: 1, total: 1 });
    expect(res.body.items).toEqual([
      expect.objectContaining({
        candidateId: candidate.id,
        mailId: null,
        state: "error",
        error: { code: "mail_gone", retryable: false },
        allowedActions: ["dismiss"],
      }),
    ]);
    await prisma.mailIntakeCandidate.delete({ where: { id: candidate.id } });
  });

  it("a stay is created from the mail through the lodging import, filed, and undone", async () => {
    const payload = {
      domain: "lodging",
      candidates: [
        {
          sourceRowIndex: 0,
          parserTemplate: "test",
          lodging: {
            name: `${prefix} Hotel`,
            type: "hotel",
            chainName: null,
            stars: null,
            address: null,
            city: "Teststadt",
            country: "DE",
            lat: null,
            lon: null,
            externalRef: null,
            notes: null,
          },
          lodgingName: `${prefix} Hotel`,
          stay: { checkIn: "2027-05-01", checkOut: "2027-05-03", bookingReference: "HOTEL777" },
        },
      ],
      parserUsed: "template",
      ollamaAvailable: false,
      llmDisabledByAdmin: false,
      llmProvider: null,
    };
    const m = await mail({ payload });
    const result = await single(m.id);
    expect(result).toMatchObject({
      state: "new",
      kind: "lodging",
      startDate: "2027-05-01",
      endDate: "2027-05-03",
      label: `${prefix} Hotel`,
    });
    const created = await request(app)
      .post(`${API}/results/${result.resultId}/create`)
      .set("Cookie", cookie)
      .send({});
    expect(created.status).toBe(200);
    expect(created.body.entry).toMatchObject({ type: "lodgingStay" });
    const stayId = created.body.entry.id as string;
    expect(
      await prisma.documentLink.count({
        where: { documentId: m.documentId, lodgingStayId: stayId },
      })
    ).toBe(1);
    await request(app)
      .post(`${API}/results/undo`)
      .set("Cookie", cookie)
      .send({ undoToken: created.body.undoToken });
    expect(await prisma.lodgingStay.count({ where: { id: stayId } })).toBe(0);
  });
  describe("auto-attach guards (security review 2026-11-30)", () => {
    const expectNoAutoAttach = async (m: { id: string; documentId: string }, flightId: string) => {
      expect(await single(m.id)).toMatchObject({ state: "documentMissing", resolution: null });
      expect(await linked(m.documentId, flightId)).toBe(0);
    };

    it("guard 1: a mail without authentication is not auto-attached", async () => {
      const flightId = await flight();
      await expectNoAutoAttach(await mail({ auth: null }), flightId);
    });

    it("guard 1: a DMARC pass for another domain is not authentication", async () => {
      const flightId = await flight();
      await expectNoAutoAttach(
        await mail({ auth: "mx.test; dmarc=pass header.from=evil.example" }),
        flightId
      );
    });

    it("guard 1: an aligned DKIM pass is enough", async () => {
      const flightId = await flight();
      const m = await mail({ auth: "mx.test; dkim=pass header.d=air.example; dmarc=none" });
      expect(await single(m.id)).toMatchObject({ state: "recorded", resolution: { auto: true } });
      expect(await linked(m.documentId, flightId)).toBe(1);
    });

    it("guard 1: an authenticated sender the catalogue does not know is not auto-attached", async () => {
      const flightId = await flight();
      await expectNoAutoAttach(await mail({ from: "b@unknown-sender.example" }), flightId);
    });

    it("guard 1 fails closed: without a configured authserv-id a forged pass header is not trusted", async () => {
      await prisma.mailIntakeSource.update({ where: { id: sourceId }, data: { authservId: null } });
      try {
        const flightId = await flight();
        await expectNoAutoAttach(await mail({}), flightId);
      } finally {
        await prisma.mailIntakeSource.update({
          where: { id: sourceId },
          data: { authservId: "mx.test" },
        });
      }
    });

    it("guard 1: only the topmost Authentication-Results counts, never a pass further down", async () => {
      const flightId = await flight();
      await expectNoAutoAttach(
        await mail({
          auth: "mx.test; dmarc=none",
          lowerAuth: ["mx.test; dmarc=pass header.from=air.example"],
        }),
        flightId
      );
    });

    it("guard 1: a topmost header of another receiver is not the provider's", async () => {
      const flightId = await flight();
      await expectNoAutoAttach(
        await mail({
          auth: "forger.example; dmarc=pass header.from=air.example",
          lowerAuth: ["mx.test; dmarc=pass header.from=air.example"],
        }),
        flightId
      );
    });

    it("guard 2: a sender the account blocked is not auto-attached", async () => {
      const rule = await request(app)
        .post(`${API}/rules`)
        .set("Cookie", cookie)
        .send({ effect: "deny", value: "a@air.example" });
      expect(rule.status).toBe(200);
      try {
        const flightId = await flight();
        await expectNoAutoAttach(await mail({}), flightId);
      } finally {
        await prisma.mailIntakeRule.deleteMany({ where: { userId } });
      }
    });

    it("guard 2: a mail the classifier excluded is not auto-attached", async () => {
      const flightId = await flight();
      await expectNoAutoAttach(await mail({ status: "excluded" }), flightId);
    });

    it("guard 3: an entry on a linked trip is not auto-attached", async () => {
      const group = await prisma.tripShareGroup.create({ data: { createdById: userId } });
      const trip = await prisma.trip.create({
        data: { userId, name: `${prefix} shared`, shareGroupId: group.id },
      });
      try {
        const flightId = await flight();
        await prisma.flight.update({ where: { id: flightId }, data: { tripId: trip.id } });
        await expectNoAutoAttach(await mail({}), flightId);
      } finally {
        await prisma.flight.deleteMany({ where: { userId } });
        await prisma.trip.delete({ where: { id: trip.id } });
        await prisma.tripShareGroup.delete({ where: { id: group.id } });
      }
    });

    it("guard 3: a shared copy of an entry is not auto-attached", async () => {
      const flightId = await flight();
      await prisma.flight.update({ where: { id: flightId }, data: { shareKey: `${prefix}-key` } });
      await expectNoAutoAttach(await mail({}), flightId);
    });
  });
  describe("review fixes: no blind writes, no double writes", () => {
    it("undo of a create refuses once the user edited the flight, and deletes nothing", async () => {
      const m = await mail({ payload: flightPayload({ ref: "EDITED11" }) });
      const result = await single(m.id);
      const created = await request(app)
        .post(`${API}/results/${result.resultId}/create`)
        .set("Cookie", cookie)
        .send({});
      const flightId = created.body.entry.id as string;
      await new Promise((r) => setTimeout(r, 20));
      const edit = await request(app)
        .put(`/api/v1/flights/${flightId}`)
        .set("Cookie", cookie)
        .send({ seatNumber: "12A" });
      expect(edit.status).toBe(200);
      const undo = await request(app)
        .post(`${API}/results/undo`)
        .set("Cookie", cookie)
        .send({ undoToken: created.body.undoToken });
      expect(undo.status).toBe(409);
      expect(undo.body.code).toBe("MAIL_UNDO_STALE");
      expect(await prisma.flight.count({ where: { id: flightId } })).toBe(1);
    });

    it("apply-update refuses when the entry changed since the evaluation", async () => {
      const flightId = await flight();
      const m = await mail({
        payload: flightPayload({ time: "09:30" }),
        mailClass: "booking_change",
      });
      const result = await single(m.id);
      const edit = await request(app)
        .put(`/api/v1/flights/${flightId}`)
        .set("Cookie", cookie)
        .send({ departureLocal: "2027-03-10T09:00" });
      expect(edit.status).toBe(200);
      const apply = await request(app)
        .post(`${API}/results/${result.resultId}/apply-update`)
        .set("Cookie", cookie)
        .send({});
      expect(apply.status).toBe(409);
      expect(apply.body.code).toBe("MAIL_RESULT_STALE");
      const stored = await prisma.flight.findUniqueOrThrow({ where: { id: flightId } });
      expect(stored.departureTime?.toISOString()).toBe("2027-03-10T08:00:00.000Z");
    });

    it("undo of an attach leaves a link that existed before the action", async () => {
      await prisma.userSettings.create({ data: { userId, data: { mailAutoAttachExact: false } } });
      const flightId = await flight();
      const m = await mail({});
      const result = await single(m.id);
      await prisma.mailImportResult.update({
        where: { id: result.resultId },
        data: { state: "documentMissing" },
      });
      await request(app)
        .post(`/api/v1/documents/${m.documentId}/links`)
        .set("Cookie", cookie)
        .send({ links: [{ entry: { type: "flight", id: flightId } }] });
      const linkedBefore = await linked(m.documentId, flightId);
      const attach = await request(app)
        .post(`${API}/results/${result.resultId}/attach`)
        .set("Cookie", cookie)
        .send({});
      expect(attach.status).toBe(200);
      await request(app)
        .post(`${API}/results/undo`)
        .set("Cookie", cookie)
        .send({ undoToken: attach.body.undoToken });
      expect(await linked(m.documentId, flightId)).toBe(linkedBefore);
    });

    it("two simultaneous creates make one flight", async () => {
      const m = await mail({ payload: flightPayload({ ref: "TWICE22" }) });
      const result = await single(m.id);
      const [a, b] = await Promise.all(
        [0, 1].map(() =>
          request(app)
            .post(`${API}/results/${result.resultId}/create`)
            .set("Cookie", cookie)
            .send({})
        )
      );
      expect([a.status, b.status]).toEqual([200, 200]);
      expect(b.body.entry.id).toBe(a.body.entry.id);
      expect(await prisma.flight.count({ where: { userId } })).toBe(1);
    });
  });
});
