/**
 * The evidence-gated classifier in the live intake (owner report 2026-11-29). A newsletter, a
 * review request or a Meldeschein never becomes a proposal; it lands in the excluded list with
 * its reason, where "doch importieren" and "Absender sperren" are one tap away. A genuine
 * confirmation that carries List-Unsubscribe still goes through; an allow rule never bypasses
 * the gate; a change or pre-arrival mail touches only a matched booking.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, jest } from "@jest/globals";
import dns from "dns";

import { prisma } from "../../../db";
import { hashPassword } from "../../../utils/password";
import { encrypt } from "../../../utils/encryption";
import { updatePolicy } from "../../externalServices/policy";
import { clearJobs, settleAllJobs } from "../../jobs/jobRegistry";
import { runSource } from "../runSource";
import { buildStatus } from "../sourceSettings";
import { acceptAttach, blockSenderOf, listExcluded, restoreExcluded } from "../exclusions";
import { addRule, listRules } from "../classify/rules";
import { buildInbox } from "../inbox";
import { buildMail, FakeMailbox } from "./helpers";

const parseDocument = jest.fn<(input: unknown) => Promise<unknown>>();
jest.mock("../../parsing/parseDocument", () => ({
  parseDocument: (input: unknown) => parseDocument(input),
}));

const BULK = ["List-Unsubscribe: <mailto:unsubscribe@berge-meer.de>"];
const newsletter = (id: string) =>
  buildMail({
    messageId: `<${id}@n>`,
    from: "Berge & Meer <keine-antwort@berge-meer.de>",
    subject: "Neue Reisen für Dich – unser Newsletter im Herbst",
    body: "Unsere Angebote im Herbst. Jetzt buchen und sparen! Newsletter abbestellen.",
    extraHeaders: BULK,
  });
const confirmation = (id: string) =>
  buildMail({
    messageId: `<${id}@c>`,
    from: "Berge & Meer <keine-antwort@berge-meer.de>",
    subject: "Berge & Meer, Ihre Buchung",
    body: "Vielen Dank für Ihre Buchung. Buchungsnummer: BM48213\nAnreise 12.12.2026",
    extraHeaders: BULK,
  });

describe("the classifier in the live intake", () => {
  const prefix = `mcl-${Date.now()}`;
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
    clearJobs();
    parseDocument.mockReset();
    parseDocument.mockResolvedValue({
      domain: "flight",
      body: { domain: "flight", flights: [{ flightNumber: "LH400" }], llmDisabledByAdmin: false },
    });
    await prisma.mailIntakeCandidate.deleteMany({});
    await prisma.mailIntakeMessage.deleteMany({});
    await prisma.mailIntakeSource.deleteMany({});
    await prisma.mailIntakeRule.deleteMany({ where: { userId } });
    await prisma.flight.deleteMany({ where: { userId } });
    await prisma.document.deleteMany({ where: { userId } });
    await updatePolicy((p) => ({ ...p, disabled: p.disabled.filter((x) => x !== "mailIntake") }));
    box = new FakeMailbox();
  });
  afterAll(async () => {
    lookup.mockRestore();
    await prisma.mailIntakeCandidate.deleteMany({});
    await prisma.mailIntakeMessage.deleteMany({});
    await prisma.mailIntakeSource.deleteMany({});
    await prisma.flight.deleteMany({ where: { userId } });
    await prisma.document.deleteMany({ where: { userId } });
    await prisma.user.deleteMany({ where: { id: userId } });
  });

  it("a Berge & Meer newsletter is excluded before parsing, keeps no document, and is listed with its reason", async () => {
    const { id } = await mkSource();
    box.add({ uid: 1, raw: newsletter("n1") });
    const result = await runSource(id, box);
    expect(result.proposed).toBe(0);
    expect(parseDocument).not.toHaveBeenCalled();
    expect(await prisma.document.count({ where: { userId } })).toBe(0);
    expect(await prisma.mailIntakeMessage.findMany()).toMatchObject([
      { status: "excluded", mailClass: "marketing", classReason: "newsletter" },
    ]);
    const { items } = await listExcluded(userId);
    expect(items).toMatchObject([
      { kind: "candidate", mailClass: "marketing", reason: "newsletter" },
    ]);
    expect((await buildStatus(userId)).source?.newsletterSkippedCount).toBe(1);
    expect((await buildInbox(userId)).items).toHaveLength(0);
  });

  it("a genuine Berge & Meer booking from the same no-reply address with List-Unsubscribe is proposed", async () => {
    const { id } = await mkSource();
    box.add({ uid: 1, raw: confirmation("c1") });
    const result = await runSource(id, box);
    expect(result.proposed).toBe(1);
    expect(await prisma.mailIntakeMessage.findFirst()).toMatchObject({
      status: "proposed",
      mailClass: "booking_confirmation",
    });
  });

  it("with Nie Newsletter switched off, a newsletter goes to the parser as before", async () => {
    const { id } = await mkSource({ neverNewsletters: false });
    box.add({ uid: 1, raw: newsletter("n2") });
    await runSource(id, box);
    expect(parseDocument).toHaveBeenCalledTimes(1);
  });

  it("an allow rule lets a sender be inspected but never bypasses the gate", async () => {
    const { id } = await mkSource({ prefilter: true });
    await addRule(userId, "allow", "unknown-tours.example");
    box.add({
      uid: 1,
      raw: buildMail({
        messageId: "<adv@u>",
        from: "Tours <hello@unknown-tours.example>",
        subject: "Hallo aus dem Süden",
        body: "Traumreisen ab nur 299 €. Jetzt buchen! Abmelden.",
      }),
    });
    await runSource(id, box);
    // inspected: the unknown domain passed the header pre-filter only because of the rule
    expect(box.downloads).toEqual([1]);
    // but never past the gate
    expect(parseDocument).not.toHaveBeenCalled();
    expect((await listExcluded(userId)).items).toHaveLength(1);
  });

  it("a deny rule excludes even a confirmation, visibly, as sender_denied", async () => {
    const { id } = await mkSource();
    await addRule(userId, "deny", "keine-antwort@berge-meer.de");
    box.add({ uid: 1, raw: confirmation("c2") });
    await runSource(id, box);
    expect(parseDocument).not.toHaveBeenCalled();
    expect((await listExcluded(userId)).items).toMatchObject([{ reason: "sender_denied" }]);
  });

  it("doch importieren downloads the excluded mail again and proposes it", async () => {
    const { id } = await mkSource();
    box.add({ uid: 1, raw: newsletter("n4") });
    await runSource(id, box);
    const [item] = (await listExcluded(userId)).items;
    const restored = await restoreExcluded(userId, "candidate", item.id, box);
    await settleAllJobs();
    expect(restored.jobId).not.toBeNull();
    expect(parseDocument).toHaveBeenCalledTimes(1);
    expect(await prisma.mailIntakeMessage.findFirst()).toMatchObject({ status: "proposed" });
    expect((await listExcluded(userId)).items).toHaveLength(0);
  });

  it("Absender sperren adds an exact-address deny rule", async () => {
    const { id } = await mkSource();
    box.add({ uid: 1, raw: newsletter("n5") });
    await runSource(id, box);
    const [item] = (await listExcluded(userId)).items;
    const rule = await blockSenderOf(userId, "candidate", item.id);
    expect(rule).toMatchObject({
      effect: "deny",
      scope: "address",
      value: "keine-antwort@berge-meer.de",
    });
    expect(await listRules(userId)).toHaveLength(1);
  });

  describe("change, cancellation and pre-arrival touch a matched booking only", () => {
    const mkFlight = () =>
      prisma.flight.create({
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

    it("a schedule change with a known reference becomes an update proposal for that flight", async () => {
      const flight = await mkFlight();
      const { id } = await mkSource();
      box.add({
        uid: 1,
        raw: buildMail({
          messageId: "<chg@lh>",
          from: "Lufthansa <noreply@lufthansa.com>",
          subject: "Flugplanänderung zu Ihrer Buchung",
          body: "Buchungsnummer: XK7Q2P\nNeue Abflugzeit 12.12.2026 10:15",
        }),
      });
      await runSource(id, box);
      const [card] = (await buildInbox(userId)).items;
      expect(card).toMatchObject({
        status: "proposed",
        mailClass: "booking_change",
        intent: "change",
        entry: { type: "flight", id: flight.id },
      });
    });

    it("a reference written with a dash still finds the booking", async () => {
      const flight = await mkFlight();
      const { id } = await mkSource();
      box.add({
        uid: 1,
        raw: buildMail({
          messageId: "<chg2@lh>",
          from: "Lufthansa <noreply@lufthansa.com>",
          subject: "Schedule change for your trip",
          body: "Booking reference: XK-7Q2P",
        }),
      });
      await runSource(id, box);
      expect((await buildInbox(userId)).items[0]).toMatchObject({
        intent: "change",
        entry: { type: "flight", id: flight.id },
      });
    });

    it.each([
      ["AB-12 345", "AB12345"],
      ["AB12345", "AB-12.345"],
    ])(
      "references match normalised on both sides (stored %s, mail %s)",
      async (stored, written) => {
        const flight = await prisma.flight.create({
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
            bookingReference: stored,
          },
        });
        const { id } = await mkSource();
        box.add({
          uid: 1,
          raw: buildMail({
            messageId: "<chg3@lh>",
            from: "Lufthansa <noreply@lufthansa.com>",
            subject: "Schedule change for your trip",
            body: `Booking reference: ${written}\nNew departure 12.12.2026`,
          }),
        });
        await runSource(id, box);
        expect((await buildInbox(userId)).items[0]).toMatchObject({
          intent: "change",
          entry: { type: "flight", id: flight.id },
        });
      }
    );

    it("a cancellation nothing matches never creates anything and waits in the excluded list", async () => {
      const { id } = await mkSource();
      box.add({
        uid: 1,
        raw: buildMail({
          messageId: "<cxl@lh>",
          from: "Lufthansa <noreply@lufthansa.com>",
          subject: "Your booking has been cancelled",
          body: "Booking reference: QQ9Z8Y",
        }),
      });
      await runSource(id, box);
      expect(parseDocument).not.toHaveBeenCalled();
      expect((await listExcluded(userId)).items).toMatchObject([
        { mailClass: "booking_cancellation", reason: "change_unmatched" },
      ]);
    });

    const meldeschein = (from: string, authResults?: string) =>
      buildMail({
        messageId: "<mld@lh>",
        from,
        subject: "Bitte Meldeschein vor der Anreise ausfüllen",
        body: "Buchungsnummer: XK7Q2P",
        ...(authResults ? { authResults } : {}),
      });

    it("a Meldeschein from a spoofed sender becomes an attach suggestion, never a link", async () => {
      const flight = await mkFlight();
      const { id } = await mkSource();
      // no Authentication-Results: DMARC never vouched for the From address
      box.add({ uid: 1, raw: meldeschein("Lufthansa <noreply@lufthansa.com>") });
      await runSource(id, box);
      expect(parseDocument).not.toHaveBeenCalled();
      expect(await prisma.documentLink.count({ where: { flightId: flight.id } })).toBe(0);
      expect((await buildInbox(userId)).items).toHaveLength(0);
      expect((await listExcluded(userId)).items).toMatchObject([
        {
          kind: "message",
          mailClass: "pre_arrival",
          reason: "attach_suggested",
          attachTo: { type: "flight", id: flight.id },
        },
      ]);
    });

    it("an authenticated booking sender is a trusted suggestion; the link — and with it any share — waits for the user", async () => {
      const flight = await mkFlight();
      const { id } = await mkSource();
      box.add({
        uid: 1,
        raw: meldeschein(
          "Lufthansa <noreply@lufthansa.com>",
          "mx.example.org; dmarc=pass header.from=lufthansa.com"
        ),
      });
      await runSource(id, box);
      const [item] = (await listExcluded(userId)).items;
      expect(item).toMatchObject({ reason: "attach_trusted" });
      // not linked, so nothing can propagate to a shared trip before the user accepts
      expect(await prisma.documentLink.count({ where: { flightId: flight.id } })).toBe(0);

      await acceptAttach(userId, item.id);
      expect(await prisma.documentLink.count({ where: { flightId: flight.id } })).toBe(1);
      // done: an attached mail lives on its entry and leaves the excluded list
      expect((await listExcluded(userId)).items).toEqual([]);
      await expect(acceptAttach(userId, item.id)).rejects.toMatchObject({
        code: "MAIL_MESSAGE_NOT_FOUND",
      });
    });
  });
});
