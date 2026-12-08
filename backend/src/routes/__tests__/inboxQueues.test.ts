import request from "supertest";
import app from "../../index";
import { prisma } from "../../db";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";
import { encrypt } from "../../utils/encryption";
import * as candidates from "../../services/mailIntake/candidates";
import { createDocument } from "../../services/documents/documentService";

/**
 * The inbox's yes/no queues for the Companion: `GET /inbox?kind=` lists each queue from the
 * service the web inbox reads, `POST /inbox/bulk` answers the four queue kinds, and an answer
 * that shares the caller's data (accepting a friend request) is refused in bulk.
 */
const stamp = Date.now();
const BULK = "/api/v1/inbox/bulk";
const LIST = "/api/v1/inbox";

describe("inbox queues", () => {
  let userId: string;
  let otherId: string;
  let cookie: string;
  let documentId: string;
  let flightId: string;
  let candidateIds: string[];
  let pendingId: string;

  const list = (kind: string) => request(app).get(`${LIST}?kind=${kind}`).set("Cookie", cookie);
  const bulk = (action: "accept" | "reject", items: { kind: string; id: string }[]) =>
    request(app).post(BULK).set("Cookie", cookie).send({ action, items });

  beforeAll(async () => {
    const passwordHash = await hashPassword("test-password");
    userId = (await prisma.user.create({ data: { username: `iq-a-${stamp}`, passwordHash } })).id;
    otherId = (
      await prisma.user.create({
        data: { username: `iq-b-${stamp}`, passwordHash, firstName: "Berta", lastName: "Beispiel" },
      })
    ).id;
    cookie = `auth_token=${generateToken(userId)}`;

    // documentLinks: a stored document proposed for a flight
    const trip = await prisma.trip.create({ data: { userId, name: "Lissabon" } });
    flightId = (
      await prisma.flight.create({
        data: {
          userId,
          tripId: trip.id,
          depIata: "FRA",
          depLat: 50.03,
          depLon: 8.56,
          arrIata: "LIS",
          arrLat: 38.77,
          arrLon: -9.13,
          status: "scheduled",
          flightNumber: "TP 571",
          departureTime: new Date("2026-06-01T08:00:00Z"),
        },
      })
    ).id;
    const { document } = await createDocument({
      userId,
      buffer: Buffer.from(`%PDF-1.4\n% iq-${stamp}\n%%EOF`),
    });
    documentId = document.id;
    await prisma.documentLinkSuggestion.create({
      data: {
        userId,
        documentId,
        entryType: "flight",
        entryId: flightId,
        contentKey: `iq-${stamp}`,
        reason: "flightNumber",
      },
    });

    // mailIntake: two scan candidates
    const source = await prisma.mailIntakeSource.create({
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
    });
    candidateIds = [];
    for (const uid of [1, 2]) {
      candidateIds.push(
        (
          await prisma.mailIntakeCandidate.create({
            data: {
              sourceId: source.id,
              userId,
              uidValidity: "1000",
              uid,
              subject: `Ihre Buchung ${uid}`,
              fromAddress: "buchung@air.example",
              receivedAt: new Date(`2026-06-0${uid}T10:00:00Z`),
              status: "open",
            },
          })
        ).id
      );
    }

    // friends: a local request from another account
    const [low, high] = [userId, otherId].sort();
    await prisma.localConnection.create({
      data: { userLowId: low, userHighId: high, state: "pending", requestedBy: otherId },
    });

    // entries: a shared-trip change that deletes an entry (never taken in bulk)
    const group = await prisma.tripShareGroup.create({ data: { createdById: otherId } });
    const shared = await prisma.trip.create({
      data: { userId, name: "Geteilte Reise", shareGroupId: group.id },
    });
    await prisma.flight.create({
      data: {
        userId,
        tripId: shared.id,
        shareKey: `iq-${stamp}`,
        depIata: "MUC",
        depLat: 48.35,
        depLon: 11.78,
        arrIata: "LHR",
        arrLat: 51.47,
        arrLon: -0.45,
        status: "scheduled",
        flightNumber: "LH 2470",
        departureTime: new Date("2026-07-01T08:00:00Z"),
      },
    });
    const item = await prisma.sharePendingItem.create({
      data: {
        userId,
        groupId: group.id,
        tripId: shared.id,
        senderKey: `user:${otherId}`,
        author: { kind: "user", id: otherId },
        changes: {
          create: {
            kind: "delete",
            entityType: "flight",
            entityKey: `iq-${stamp}`,
            after: { reason: "deleted" },
            label: "FRA – LIS",
          },
        },
      },
    });
    pendingId = item.id;
  });
  afterAll(async () => {
    await prisma.user.deleteMany({ where: { id: { in: [userId, otherId] } } });
    await prisma.$disconnect();
  });

  it("lists each queue as { kind, id, title, subtitle, at }", async () => {
    const docs = await list("documentLinks");
    expect(docs.status).toBe(200);
    expect(docs.body.data).toEqual([
      expect.objectContaining({
        kind: "documentLinks",
        id: documentId,
        subtitle: expect.any(String),
      }),
    ]);
    const mail = await list("mailIntake");
    expect(mail.body.data.map((i: { id: string }) => i.id).sort()).toEqual(
      [...candidateIds].sort()
    );
    expect(mail.body.data[0]).toEqual({
      kind: "mailIntake",
      id: expect.any(String),
      title: expect.stringContaining("Ihre Buchung"),
      subtitle: "buchung@air.example",
      at: expect.any(String),
    });
    const friends = await list("friends");
    expect(friends.body.data).toEqual([
      expect.objectContaining({ kind: "friends", id: `local:${otherId}`, title: "Berta Beispiel" }),
    ]);
    const entries = await list("entries");
    expect(entries.body.data).toEqual([
      expect.objectContaining({ kind: "entries", id: pendingId, title: "Geteilte Reise" }),
    ]);
  });

  it("refuses an unknown queue kind", async () => {
    expect((await list("nope")).status).toBe(400);
  });

  it("a friend request is never accepted in bulk, a decline is", async () => {
    const id = `local:${otherId}`;
    const accepted = await bulk("accept", [{ kind: "friends", id }]);
    expect(accepted.body.data.results).toEqual([
      { kind: "friends", id, outcome: "skipped", reason: "CONFIRMATION_REQUIRED" },
    ]);
    expect((await list("friends")).body.data).toHaveLength(1);
    const declined = await bulk("reject", [{ kind: "friends", id }]);
    expect(declined.body.data.results[0]).toMatchObject({ outcome: "done" });
    expect((await list("friends")).body.data).toHaveLength(0);
  });

  it("a shared change that deletes an entry is skipped in bulk accept and closed by reject", async () => {
    const accepted = await bulk("accept", [{ kind: "entries", id: pendingId }]);
    expect(accepted.body.data.results).toEqual([
      { kind: "entries", id: pendingId, outcome: "skipped", reason: "needsInput" },
    ]);
    const rejected = await bulk("reject", [{ kind: "entries", id: pendingId }]);
    expect(rejected.body.data.results[0]).toMatchObject({ outcome: "done" });
    expect((await list("entries")).body.data).toHaveLength(0);
  });

  it("accepting mails starts ONE import job for all of them and hands its id back", async () => {
    const start = jest
      .spyOn(candidates, "startImport")
      .mockResolvedValue({ id: "job-1" } as Awaited<ReturnType<typeof candidates.startImport>>);
    try {
      const res = await bulk("accept", [
        { kind: "mailIntake", id: candidateIds[0] },
        { kind: "mailIntake", id: candidateIds[1] },
        { kind: "mailIntake", id: "00000000-0000-4000-8000-000000000000" },
      ]);
      expect(start).toHaveBeenCalledTimes(1);
      expect(start.mock.calls[0][1].sort()).toEqual([...candidateIds].sort());
      expect(res.body.data.results).toEqual([
        { kind: "mailIntake", id: candidateIds[0], outcome: "done", jobId: "job-1" },
        { kind: "mailIntake", id: candidateIds[1], outcome: "done", jobId: "job-1" },
        {
          kind: "mailIntake",
          id: "00000000-0000-4000-8000-000000000000",
          outcome: "failed",
          reason: "NOT_FOUND",
        },
      ]);
    } finally {
      start.mockRestore();
    }
  });

  it("mail accepts over the per-user connect budget are skipped as RATE_LIMITED, no import starts", async () => {
    const start = jest.spyOn(candidates, "startImport");
    const { answerInBulk } = await import("../../services/inbox/bulk");
    try {
      const results = await answerInBulk(
        userId,
        { action: "accept", items: candidateIds.map((id) => ({ kind: "mailIntake", id })) },
        async () => false
      );
      expect(results.map((r) => [r.outcome, r.reason])).toEqual([
        ["skipped", "RATE_LIMITED"],
        ["skipped", "RATE_LIMITED"],
      ]);
      expect(start).not.toHaveBeenCalled();
    } finally {
      start.mockRestore();
    }
  });

  it("the connect budget is shared with the per-item limiter and runs out without hanging", async () => {
    const { spendMailConnect, mailConnectStore } =
      await import("../../middleware/mailConnectLimit");
    const req = { userId: `budget-${stamp}` } as never;
    const answers: boolean[] = [];
    for (let i = 0; i < 22; i += 1) answers.push(await spendMailConnect(req));
    expect(answers.slice(0, 20).every(Boolean)).toBe(true);
    expect(answers.slice(20)).toEqual([false, false]);
    await mailConnectStore.resetKey?.(`budget-${stamp}`);
  });

  it("a connect budget that cannot be read fails closed instead of allowing or hanging", async () => {
    const { spendMailConnect } = await import("../../middleware/mailConnectLimit");
    const broken = {
      increment: async () => {
        throw new Error("store down");
      },
      decrement: async () => {},
      resetKey: async () => {},
    };
    await expect(spendMailConnect({ userId: "x" } as never, broken)).resolves.toBe(false);
    const { answerInBulk } = await import("../../services/inbox/bulk");
    const results = await answerInBulk(
      userId,
      { action: "accept", items: [{ kind: "mailIntake", id: candidateIds[0] }] },
      () => spendMailConnect({ userId } as never, broken)
    );
    expect(results[0]).toMatchObject({ outcome: "skipped", reason: "RATE_LIMITED" });
  });

  it("ignores a mail candidate in bulk and reports an unknown one as failed", async () => {
    const res = await bulk("reject", [
      { kind: "mailIntake", id: candidateIds[0] },
      { kind: "mailIntake", id: "00000000-0000-4000-8000-000000000000" },
    ]);
    expect(res.body.data.results).toEqual([
      { kind: "mailIntake", id: candidateIds[0], outcome: "done" },
      {
        kind: "mailIntake",
        id: "00000000-0000-4000-8000-000000000000",
        outcome: "failed",
        reason: "NOT_FOUND",
      },
    ]);
    expect((await list("mailIntake")).body.data).toHaveLength(1);
  });

  it("accepting a document link proposal links the document", async () => {
    const res = await bulk("accept", [{ kind: "documentLinks", id: documentId }]);
    expect(res.body.data.results).toEqual([
      { kind: "documentLinks", id: documentId, outcome: "done" },
    ]);
    expect(await prisma.documentLink.count({ where: { documentId, flightId } })).toBe(1);
    expect((await list("documentLinks")).body.data).toHaveLength(0);
  });
});
