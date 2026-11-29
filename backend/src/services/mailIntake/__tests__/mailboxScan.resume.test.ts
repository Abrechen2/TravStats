/**
 * "Postfach durchsuchen" survives a restart (owner, 2026-11-29: "der Server hat den Auftrag
 * vergessen") and classifies what it takes: review requests, pre-arrival mail, account notices
 * and newsletters go to the excluded list, not to "probably missing".
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, jest } from "@jest/globals";
import dns from "dns";

import { prisma } from "../../../db";
import { hashPassword } from "../../../utils/password";
import { encrypt } from "../../../utils/encryption";
import { updatePolicy } from "../../externalServices/policy";
import { settleAllJobs, clearJobs } from "../../jobs/jobRegistry";
import {
  forgetActiveScans,
  getScan,
  MAX_RESUME_ATTEMPTS,
  recoverScans,
  startScan,
} from "../mailboxScan";
import { listCandidates } from "../candidates";
import { listExcluded } from "../exclusions";
import { buildMail, FakeMailbox } from "./helpers";

jest.mock("../../parsing/parseDocument", () => ({ parseDocument: jest.fn() }));

const mail = (uid: number, from: string, subject: string, extraHeaders: string[] = []) =>
  buildMail({ messageId: `<s${uid}@x>`, from, subject, extraHeaders });
const privateMail = (uid: number) => mail(uid, "Tante <tante@family.example>", `Fotos ${uid}`);
const STALE = () => new Date(Date.now() - 10 * 60_000);

describe("mailbox scan — classification and restart recovery", () => {
  const prefix = `msr-${Date.now()}`;
  let userId: string;
  let sourceId: string;
  let box: FakeMailbox;
  let lookup: jest.SpiedFunction<typeof dns.promises.lookup>;

  /** The durable row a scan leaves behind when its process dies after 500 of 1201 headers. */
  const orphanedScan = (over: Record<string, unknown> = {}) =>
    prisma.mailIntakeScan.create({
      data: {
        sourceId,
        userId,
        status: "running",
        uidValidity: "1000",
        snapshotUid: 1201,
        cursorUid: 500,
        total: 1201,
        scanned: 500,
        skipped: 500,
        heartbeatAt: STALE(),
        ...over,
      },
    });

  beforeAll(async () => {
    lookup = jest.spyOn(dns.promises, "lookup");
    lookup.mockImplementation((async () => [{ address: "93.184.216.34", family: 4 }]) as never);
    const passwordHash = await hashPassword("password123");
    userId = (await prisma.user.create({ data: { username: `${prefix}-a`, passwordHash } })).id;
  });

  beforeEach(async () => {
    clearJobs();
    forgetActiveScans();
    await prisma.mailIntakeCandidate.deleteMany({});
    await prisma.mailIntakeScan.deleteMany({});
    await prisma.mailIntakeMessage.deleteMany({});
    await prisma.mailIntakeSource.deleteMany({});
    await updatePolicy((p) => ({ ...p, disabled: p.disabled.filter((x) => x !== "mailIntake") }));
    box = new FakeMailbox();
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
          enabled: true,
          uidValidity: "1000",
        },
      })
    ).id;
  });

  afterAll(async () => {
    lookup.mockRestore();
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("lists the booking and sends review, upcoming stay, new messages and newsletter to the excluded list", async () => {
    box.add({
      uid: 1,
      raw: mail(1, "B&M <keine-antwort@berge-meer.de>", "Berge & Meer, Ihre Buchung"),
    });
    box.add({
      uid: 2,
      raw: mail(2, "B&M <keine-antwort@berge-meer.de>", "Herbst-Newsletter: Traumreisen", [
        "List-Unsubscribe: <mailto:u@berge-meer.de>",
      ]),
    });
    box.add({
      uid: 3,
      raw: mail(3, "Booking <noreply@booking.com>", "Upcoming stay at Hotel Aurora"),
    });
    box.add({
      uid: 4,
      raw: mail(4, "Booking <noreply@booking.com>", "Sie haben neue Nachrichten"),
    });
    box.add({ uid: 5, raw: mail(5, "Booking <noreply@booking.com>", "Wie war Ihr Aufenthalt?") });
    await startScan(userId, {}, box, 0);
    await settleAllJobs();

    expect(await getScan(userId)).toMatchObject({ status: "done", candidates: 1, excluded: 4 });
    const { items } = await listCandidates(userId);
    expect(items.map((i) => i.subject)).toEqual(["Berge & Meer, Ihre Buchung"]);
    const excluded = (await listExcluded(userId)).items.map((i) => [i.subject, i.reason]);
    expect(excluded).toEqual(
      expect.arrayContaining([
        ["Herbst-Newsletter: Traumreisen", "newsletter"],
        ["Upcoming stay at Hotel Aurora", "pre_arrival"],
        ["Sie haben neue Nachrichten", "account_notice"],
        ["Wie war Ihr Aufenthalt?", "review_request"],
      ])
    );
    expect(box.downloads).toEqual([]);
  });

  it("resumes automatically after a restart, from the cursor, without help from the user", async () => {
    for (let uid = 1; uid <= 1200; uid += 1) box.add({ uid, raw: privateMail(uid) });
    box.add({
      uid: 1201,
      raw: mail(1201, "LH <noreply@lufthansa.com>", "Ihre Buchungsbestätigung"),
    });
    await orphanedScan();
    // the UI reads the durable row: an orphaned scan says so instead of "running" forever
    expect((await getScan(userId))?.status).toBe("interrupted");

    expect(await recoverScans(box, 0)).toBe(1);
    await settleAllJobs();
    expect(Math.min(...box.headerFetches)).toBe(501);
    expect(await getScan(userId)).toMatchObject({ status: "done", scanned: 1201, candidates: 1 });
    expect((await prisma.mailIntakeScan.findFirst())?.resumeAttempts).toBe(0);
  });

  it("leaves a scan alone whose heartbeat another process still writes", async () => {
    box.add({ uid: 1, raw: privateMail(1) });
    await orphanedScan({ heartbeatAt: new Date() });
    expect(await recoverScans(box, 0)).toBe(0);
    expect((await getScan(userId))?.status).toBe("running");
  });

  it("a change of a booking already recorded is listed, not hidden as already there", async () => {
    await prisma.flight.deleteMany({ where: { userId } });
    await prisma.flight.create({
      data: {
        userId,
        depIata: "FRA",
        depLat: 50,
        depLon: 8,
        arrIata: "JFK",
        arrLat: 40,
        arrLon: -73,
        departureTime: new Date("2026-12-12T08:00:00Z"),
        status: "scheduled",
        bookingReference: "XK7Q2P",
      },
    });
    box.add({ uid: 1, raw: mail(1, "LH <noreply@lufthansa.com>", "Flugplanänderung XK7Q2P") });
    box.add({
      uid: 2,
      raw: mail(2, "LH <noreply@lufthansa.com>", "Ihre Buchungsbestätigung XK7Q2P"),
    });
    await startScan(userId, {}, box, 0);
    await settleAllJobs();
    await prisma.flight.deleteMany({ where: { userId } });
    expect(await getScan(userId)).toMatchObject({ matched: 1, candidates: 1 });
    expect((await listCandidates(userId)).items).toMatchObject([
      { subject: "Flugplanänderung XK7Q2P", mailClass: "booking_change" },
    ]);
  });

  it("never walks past the snapshot: mail that arrived after the scan began is the live intake's", async () => {
    for (let uid = 1; uid <= 1201; uid += 1) box.add({ uid, raw: privateMail(uid) });
    box.add({
      uid: 1500,
      raw: mail(1500, "LH <noreply@lufthansa.com>", "Ihre Buchungsbestätigung"),
    });
    await orphanedScan();
    await recoverScans(box, 0);
    await settleAllJobs();
    expect(box.headerFetches).not.toContain(1500);
    expect(await getScan(userId)).toMatchObject({ status: "done", candidates: 0 });
  });

  it("a changed UIDVALIDITY rescans the folder from the start without listing a mail twice", async () => {
    box.add({ uid: 7, raw: mail(7, "LH <noreply@lufthansa.com>", "Ihre Buchungsbestätigung") });
    await startScan(userId, {}, box, 0);
    await settleAllJobs();
    expect(await prisma.mailIntakeCandidate.count()).toBe(1);

    // the folder was rebuilt: new UIDVALIDITY, the same mail under a new UID
    box.uidValidity = "2000";
    box.mails = [];
    box.add({ uid: 1, raw: mail(7, "LH <noreply@lufthansa.com>", "Ihre Buchungsbestätigung") });
    await prisma.mailIntakeScan.updateMany({ data: { status: "running", heartbeatAt: STALE() } });
    await recoverScans(box, 0);
    await settleAllJobs();
    expect(await getScan(userId)).toMatchObject({ status: "done", scanned: 1 });
    expect(await prisma.mailIntakeCandidate.count()).toBe(1);
  });

  it("gives up visibly after repeated resumes without progress instead of looping", async () => {
    box.add({ uid: 1, raw: privateMail(1) });
    await orphanedScan({ resumeAttempts: MAX_RESUME_ATTEMPTS });
    expect(await recoverScans(box, 0)).toBe(0);
    expect(await getScan(userId)).toMatchObject({ status: "failed", error: "resume_exhausted" });
  });
});
