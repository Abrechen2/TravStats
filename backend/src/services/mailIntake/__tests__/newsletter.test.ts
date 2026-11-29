/**
 * Newsletters never reach the inbox (owner, 2026-11-29: a Berge & Meer newsletter did). Bulk
 * headers without any booking signal are skipped before parsing and counted; a booking
 * confirmation that carries List-Unsubscribe is still parsed; a sender rule overrides.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, jest } from "@jest/globals";
import dns from "dns";

import { prisma } from "../../../db";
import { hashPassword } from "../../../utils/password";
import { encrypt } from "../../../utils/encryption";
import { updatePolicy } from "../../externalServices/policy";
import { runSource } from "../runSource";
import { buildStatus } from "../sourceSettings";
import { hasBookingSignal } from "../newsletter";
import { buildMail, FakeMailbox } from "./helpers";

const parseDocument = jest.fn<(input: unknown) => Promise<unknown>>();
jest.mock("../../parsing/parseDocument", () => ({
  parseDocument: (input: unknown) => parseDocument(input),
}));

const BULK = ["List-Unsubscribe: <mailto:unsubscribe@bergeundmeer.example>"];
const newsletter = (id: string, from = "Berge & Meer <news@bergeundmeer.example>") =>
  buildMail({
    messageId: `<${id}@n>`,
    from,
    subject: "Neue Reisen für Dich: Buchung jetzt sichern",
    body: "Unsere Angebote im Herbst. Jetzt buchen und sparen! Abmelden unten.",
    extraHeaders: BULK,
  });
const confirmation = (id: string) =>
  buildMail({
    messageId: `<${id}@c>`,
    from: "Berge & Meer <service@bergeundmeer.example>",
    subject: "Ihre Buchungsbestätigung",
    body: "Vielen Dank. Buchungsnummer: BM48213 \nAnreise 12.12.2026",
    extraHeaders: BULK,
  });

describe("newsletters in the mail intake", () => {
  const prefix = `mnl-${Date.now()}`;
  let userId: string;
  let box: FakeMailbox;
  let lookup: jest.SpiedFunction<typeof dns.promises.lookup>;

  const mkSource = (over: Record<string, unknown> = {}) =>
    prisma.mailIntakeSource.create({
      data: {
        kind: "imap_folder",
        userId,
        host: "imap.example.org",
        port: 993,
        tlsMode: "tls",
        username: "me@example.org",
        passwordEncrypted: encrypt("secret-pw"),
        folder: "INBOX",
        prefilter: false,
        enabled: true,
        uidValidity: "1000",
        ...over,
      },
    });

  beforeAll(async () => {
    lookup = jest.spyOn(dns.promises, "lookup");
    lookup.mockImplementation((async () => [{ address: "93.184.216.34", family: 4 }]) as never);
    userId = (
      await prisma.user.create({
        data: { username: `${prefix}-a`, passwordHash: await hashPassword("password123") },
      })
    ).id;
  });
  beforeEach(async () => {
    parseDocument.mockReset();
    parseDocument.mockResolvedValue({
      domain: "flight",
      body: { domain: "flight", flights: [{ flightNumber: "LH400" }], llmDisabledByAdmin: false },
    });
    await prisma.mailIntakeMessage.deleteMany({});
    await prisma.mailIntakeSource.deleteMany({});
    await prisma.document.deleteMany({ where: { userId } });
    await updatePolicy((p) => ({ ...p, disabled: p.disabled.filter((x) => x !== "mailIntake") }));
    box = new FakeMailbox();
  });
  afterAll(async () => {
    lookup.mockRestore();
    await prisma.mailIntakeMessage.deleteMany({});
    await prisma.mailIntakeSource.deleteMany({});
    await prisma.document.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("a newsletter is skipped before parsing, kept as no document, and counted", async () => {
    const { id } = await mkSource();
    box.add({ uid: 1, raw: newsletter("n1") });
    const result = await runSource(id, box);
    expect(result.proposed).toBe(0);
    expect(parseDocument).not.toHaveBeenCalled();
    expect(await prisma.document.count({ where: { userId } })).toBe(0);
    const rows = await prisma.mailIntakeMessage.findMany();
    expect(rows).toMatchObject([{ status: "skipped", reason: "newsletter" }]);
    const status = await buildStatus(userId);
    expect(status.source?.newsletterSkippedCount).toBe(1);
  });

  it("a booking confirmation with List-Unsubscribe is still parsed", async () => {
    const { id } = await mkSource();
    box.add({ uid: 1, raw: confirmation("c1") });
    const result = await runSource(id, box);
    expect(result.proposed).toBe(1);
    expect(parseDocument).toHaveBeenCalledTimes(1);
    expect(await prisma.mailIntakeMessage.count({ where: { reason: "newsletter" } })).toBe(0);
  });

  it("a sender the user added as a booking sender overrides the newsletter verdict", async () => {
    const { id } = await mkSource({ senderDomains: ["bergeundmeer.example"] });
    box.add({ uid: 1, raw: newsletter("n2") });
    const result = await runSource(id, box);
    expect(result.proposed).toBe(1);
    expect(parseDocument).toHaveBeenCalledTimes(1);
  });

  it("booking signals: a labelled code or a check-in time count, marketing words do not", () => {
    expect(hasBookingSignal(null, "Buchungsnummer: AB12CD")).toBe(true);
    expect(hasBookingSignal(null, "Booking reference XJ47QZ9")).toBe(true);
    expect(hasBookingSignal(null, "Booking reference ABCDEF")).toBe(true);
    expect(hasBookingSignal(null, "Online check-in opens 22:15 on 3 Dec")).toBe(true);
    expect(hasBookingSignal("Jetzt Buchung sichern", "Buchungsnummer finden Sie später")).toBe(
      false
    );
    expect(hasBookingSignal(null, "Check-in leicht gemacht: unsere Tipps")).toBe(false);
  });
});
