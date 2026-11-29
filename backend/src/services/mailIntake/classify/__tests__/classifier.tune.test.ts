/**
 * The 2026-11-29 tuning against a real mailbox scan (synthetic subjects in the same shapes, no
 * personal data): day-of-travel mail, upsells, payment receipts, property messages, time
 * changes and non-travel "Buchungsbestätigungen" were listed as missing bookings, "other" stayed
 * open, and confirmations of flights and stays already entered were listed as missing.
 */
import { describe, it, expect } from "@jest/globals";

import { classifyMail } from "../classifier";
import type { MailClass } from "../cues";
import { decideLive, decideScan } from "../decide";
import { profileOf } from "../senderProfiles";
import { hasTravelEvidence } from "../travelEvidence";
import { buildPresence, isPresent, subjectDate } from "../../candidatePresence";

const classOf = (from: string, subject: string): MailClass =>
  classifyMail({ from, subject, bulk: {}, profile: profileOf(from, true) }).mailClass;

const scan = (from: string, subject: string, kind: string | null = "flight") => {
  const c = classifyMail({ from, subject, bulk: {}, profile: profileOf(from, kind !== null) });
  return decideScan(c, {
    neverNewsletters: true,
    travel: hasTravelEvidence({ subject, from, kind }),
  });
};

const CASES: Array<[string, string, MailClass]> = [
  // Day of travel: attaches to a flight, never creates one.
  [
    "flight.service@air.example",
    "Abflug-Gate K21 für Ihren Flug XY1234 Stadt A - Stadt B am 17.10.2030",
    "pre_arrival",
  ],
  ["flight.service@air.example", "Abflug von Gate G26 | Ihr Flug nach Stadt B", "pre_arrival"],
  [
    "flight.change@air.example",
    "Gateänderung: Abflug von Gate A24 | Ihr Flug nach Stadt B",
    "pre_arrival",
  ],
  [
    "bordkarte@air.example",
    "Sie sind eingecheckt: XY1234, AAA-BBB, 17OCT30, 08:05, Gate K, Sitz 3F, Bordkarte",
    "pre_arrival",
  ],
  [
    "bordkarte@air.example",
    "Bordkarte für Ihren Flug | AAA nach BBB am 9. April 2030",
    "pre_arrival",
  ],
  [
    "flight.service@air.example",
    "Ihr Gepäckbeleg 0001 für Stadt A – Stadt B am 6. Juni 2030",
    "pre_arrival",
  ],
  [
    "flight.service@air.example",
    "Ihre persönlichen Reiseinformationen für  Stadt A – Stadt B",
    "pre_arrival",
  ],
  [
    "do-not-reply@air.example",
    "Check in online for your flight to City B on 17 October",
    "pre_arrival",
  ],
  ["noreply@air.example", "Your Boarding Pass Confirmation", "pre_arrival"],
  [
    "flight.service@air.example",
    "Ihr Sitzplatz hat sich geändert | Flug XY95 von AAA nach BBB am 09 April 2030",
    "pre_arrival",
  ],
  [
    "do-not-reply@notification.activity.example",
    "Are you ready for your Bridge Climb?",
    "pre_arrival",
  ],
  [
    "do-not-reply@notification.activity.example",
    "Mach dich bereit, deine Aktivität ABC123 geht bald los",
    "pre_arrival",
  ],
  ["koa@email.camp.example", "Lakeside Holiday - Check In Email", "pre_arrival"],
  // Upsell.
  [
    "flight.service@air.example",
    "Geben Sie Handgepäck kostenlos für Ihren Flug nach Stadt B auf",
    "marketing",
  ],
  ["flight.service@air.example", " Mehr Komfort für Ihren Flug ", "marketing"],
  [
    "flight.service@air.example",
    "Ihr Flug, Ihre Wahl | Von Stadt A nach Stadt B am 18Mai2030",
    "marketing",
  ],
  [
    "email.campaign@sg.platform.example",
    "Alex, your trip is booked! So where to next?",
    "marketing",
  ],
  // Payment receipts: attach to a stay as a document, never create one.
  ["noreply-payments@platform.example", "Das ist Ihr Zahlungsbeleg", "payment_receipt"],
  ["koa@email.camp.example", "Payment Receipt", "payment_receipt"],
  ["x@property.booking.com", "Your payment confirmation from Hotel Example", "payment_receipt"],
  [
    "noreply-invalidcc@platform.example",
    "Kartenüberprüfung erforderlich, um Stornierung zu vermeiden",
    "payment_receipt",
  ],
  // Property messages.
  ["123-ab.cd@property.booking.com", "Ruhetag Hotel Example", "account_notice"],
  ["123-ab.cd@property.booking.com", "Hotel Example Berlin Mitte", "account_notice"],
  // Changes of a matched booking.
  [
    "flight.change@air.example",
    "Aktualisierung: Ihr Flug nach Stadt B startet um 21:40 Uhr",
    "booking_change",
  ],
  ["flight.change@air.example", "Verspätung Ihres Fluges nach Stadt B", "booking_change"],
  [
    "noreply@platform.example",
    "Ihre aktualisierte Buchung in der Unterkunft Hotel Example",
    "booking_change",
  ],
  [
    "flight.change@air.example",
    "Stornierungsbestätigung für Buchungsreferenz ABC123",
    "booking_cancellation",
  ],
  // Account mail that would otherwise read as a change.
  ["noreply@rail.example", "Konto-Aktivität: Passwort geändert", "account_notice"],
  // Reviews that name a ticket.
  [
    "hello@mkt.activity.example",
    "Schreibe eine Bewertung zu Stadt: E-Ticket für die Aussichtsplattform",
    "review_request",
  ],
  // Real bookings stay bookings.
  ["booking@air.example", "Flight booking confirmation and invoice", "booking_confirmation"],
  [
    "do-not-reply@notification.activity.example",
    "Buchung ABC123 bestätigt | Ticket-Anweisungen",
    "booking_confirmation",
  ],
  [
    "online@booking.air.example",
    "Buchungsdetails | Abflug: 17 Oktober 2030 | AAA-BBB",
    "booking_confirmation",
  ],
  [
    "noreply@platform.example",
    "Danke! Ihre Buchung ist bestätigt: Hotel Example",
    "booking_confirmation",
  ],
];

describe("mail classifier tuning (2026-11-29)", () => {
  it.each(CASES)("%s · %s → %s", (from, subject, expected) => {
    expect(classOf(from, subject)).toBe(expected);
  });

  it('"other" is never open in the missing-bookings list', () => {
    expect(scan("noreply@air.example", "Du brauchst unsere App")).toEqual({
      action: "exclude",
      reason: "unclear",
    });
  });

  it("a booking confirmation from a non-travel sender is excluded as not travel", () => {
    expect(scan("buchung@testcentre.example", "MediPrime - Buchungsbestätigung", null)).toEqual({
      action: "exclude",
      reason: "not_travel",
    });
    expect(scan("info@shop.diy.example", "Bestätigung deiner DIY Reservierung 123", null)).toEqual({
      action: "exclude",
      reason: "not_travel",
    });
    // A travel word in the subject or the sender's domain keeps an unknown sender's mail.
    expect(
      scan("office@seecamping.example", "Buchungsbestätigung Seecamping 2030", null).action
    ).toBe("candidate");
    expect(
      scan("me@work.example", 'Fwd: Buchungsbestätigung Ihrer Unterkunft "Hotel X"', null).action
    ).toBe("candidate");
  });

  it("day-of-travel mail and payment receipts attach to a matched booking and never create one", () => {
    for (const subject of [
      "Bordkarte für Ihren Flug | AAA nach BBB",
      "Das ist Ihr Zahlungsbeleg",
    ]) {
      const c = classifyMail({
        from: "x@air.example",
        subject,
        bulk: {},
        profile: "transactional",
        text: "",
      });
      expect(decideLive(c, { matched: true, neverNewsletters: true, travel: true }).action).toBe(
        "attach"
      );
      expect(decideLive(c, { matched: false, neverNewsletters: true, travel: true }).action).toBe(
        "exclude"
      );
    }
  });
});

describe("already entered (dedupe against existing entries)", () => {
  const presence = buildPresence({
    flights: [
      {
        flightNumber: "XY2460",
        departureTime: new Date("2030-09-18T06:25:00Z"),
        depIata: "AAA",
        arrIata: "BBB",
      },
      {
        flightNumber: "XY100",
        departureTime: new Date("2030-11-18T07:30:00Z"),
        depIata: "AAA",
        arrIata: "CCC",
      },
      {
        flightNumber: "XY200",
        departureTime: new Date("2030-11-18T09:25:00Z"),
        depIata: "CCC",
        arrIata: "DDD",
      },
    ],
    airports: [
      { iata: "AAA", city: "Munich", municipalityName: null },
      { iata: "BBB", city: "Bergstadt (Nord)", municipalityName: "Bergstadt" },
    ],
    stays: [
      {
        checkIn: new Date("2030-10-04T00:00:00Z"),
        lodgingName: "Hotel Example Alexanderplatz Hotel",
      },
    ],
  });
  const at = (iso: string) => new Date(iso);

  it("reads the subject's travel day in the shapes airlines write it", () => {
    expect(subjectDate("am 23.11.2030", null)).toBe(Date.UTC(2030, 10, 23));
    expect(subjectDate("17OCT30, 08:05", null)).toBe(Date.UTC(2030, 9, 17));
    expect(subjectDate("am 9. April 2030", null)).toBe(Date.UTC(2030, 3, 9));
    expect(subjectDate("am 18Mai2030", null)).toBe(Date.UTC(2030, 4, 18));
    expect(subjectDate("on April 27 2030", null)).toBe(Date.UTC(2030, 3, 27));
    expect(subjectDate("on 17 October", at("2030-09-01T00:00:00Z"))).toBe(Date.UTC(2030, 9, 17));
  });

  it("a flight confirmation names both airports (German city names count) on the day", () => {
    expect(
      isPresent(
        "Vielen Dank für Ihre Buchung | von München nach Bergstadt am 18 September 2030",
        at("2030-07-01T00:00:00Z"),
        presence
      )
    ).toBe(true);
    // A home airport alone is not enough.
    expect(
      isPresent(
        "Vielen Dank für Ihre Buchung | von München nach Wien am 18 September 2030",
        at("2030-07-01T00:00:00Z"),
        presence
      )
    ).toBe(false);
    // Another day is another flight.
    expect(
      isPresent(
        "Buchungsdetails | Abflug: 20 Oktober 2030 | AAA-BBB",
        at("2030-07-01T00:00:00Z"),
        presence
      )
    ).toBe(false);
  });

  it("an itinerary flown on two legs counts (AAA-DDD via CCC)", () => {
    expect(
      isPresent(
        "Buchungsdetails | Abflug: 18 November 2030 | AAA-DDD",
        at("2030-09-05T00:00:00Z"),
        presence
      )
    ).toBe(true);
  });

  it("a stay confirmation names the lodging, check-in within the year after the mail", () => {
    expect(
      isPresent(
        "Danke! Ihre Buchung ist bestätigt: Hotel Example Alexanderplatz",
        at("2030-09-01T00:00:00Z"),
        presence
      )
    ).toBe(true);
    expect(
      isPresent(
        "Danke! Ihre Buchung ist bestätigt: Hotel Example Alexanderplatz",
        at("2032-09-01T00:00:00Z"),
        presence
      )
    ).toBe(false);
    expect(
      isPresent(
        "Danke! Ihre Buchung ist bestätigt: Other Inn",
        at("2030-09-01T00:00:00Z"),
        presence
      )
    ).toBe(false);
  });

  it("an intermediate airport named twice is no itinerary (CCC-EEE against AAA-CCC + CCC-DDD)", () => {
    expect(
      isPresent(
        "Buchungsdetails | Abflug: 18 November 2030 | CCC-EEE",
        at("2030-09-05T00:00:00Z"),
        presence
      )
    ).toBe(false);
  });

  it("a second reservation at the same house on another day stays missing; the same mail twice does not", () => {
    const own = buildPresence({
      flights: [],
      airports: [],
      stays: [{ checkIn: new Date("2030-10-04T00:00:00Z"), lodgingName: "Hotel Example Garden" }],
    });
    const subject = "Danke! Ihre Buchung ist bestätigt: Hotel Example Garden";
    expect(isPresent(subject, at("2030-09-01T08:00:00Z"), own)).toBe(true);
    expect(isPresent(subject, at("2030-09-01T09:00:00Z"), own)).toBe(true);
    expect(isPresent(subject, at("2030-09-20T08:00:00Z"), own)).toBe(false);
  });

  it("the scan excludes a confirmation already entered as already_present, but lists a change of it", () => {
    const confirm = classifyMail({
      from: "x@platform.example",
      subject: "Ihre Buchung ist bestätigt",
      bulk: {},
      profile: "transactional",
    });
    expect(decideScan(confirm, { neverNewsletters: true, travel: true, present: true })).toEqual({
      action: "exclude",
      reason: "already_present",
    });
    const change = classifyMail({
      from: "x@platform.example",
      subject: "Buchung geändert",
      bulk: {},
      profile: "transactional",
    });
    expect(decideScan(change, { neverNewsletters: true, travel: true, present: true }).action).toBe(
      "candidate"
    );
  });
});
