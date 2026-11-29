/**
 * A labelled fixture set for the mail classifier — synthetic mails, no real personal mail —
 * covering every class in German and English, plus the creation gate, the scan's header-only
 * decision and the precedence of the user's rules. The owner's 2026-11-29 report is the core:
 * "Sie haben neue Nachrichten", "Upcoming stay", "Wie war Ihr Aufenthalt?", "Meldeschein
 * ausfüllen", Berge & Meer adverts and Miles & More marketing were proposed as bookings, while
 * "Berge & Meer, Ihre Buchung" from keine-antwort@… must stay.
 */
import { describe, it, expect } from "@jest/globals";

import { classifyMail, type BulkHeaders, type ClassifyInput } from "../classifier";
import type { MailClass } from "../cues";
import { decideLive, decideScan } from "../decide";
import { extractEvidence, isCoherent } from "../evidence";
import { ruleVerdict, subjectStem, type RuleSet } from "../rules";
import { profileOf, type SenderProfile } from "../senderProfiles";
import { normalizeReference } from "../bookingLookup";

interface Fixture {
  name: string;
  from: string;
  subject: string;
  text?: string;
  bulk?: BulkHeaders;
  booking?: boolean;
  expect: MailClass;
  gate?: "pass" | "fail";
}

const LIST: BulkHeaders = { listUnsubscribe: true };

const FIXTURES: Fixture[] = [
  {
    name: "DE: Berge & Meer genuine booking from keine-antwort@ with List-Unsubscribe",
    from: "keine-antwort@berge-meer.de",
    subject: "Berge & Meer, Ihre Buchung",
    text: "Vielen Dank! Buchungsnummer: 4711238\nReisetermin: 12.05.2027\nGesamtpreis: 1.998,00 €",
    bulk: LIST,
    expect: "booking_confirmation",
    gate: "pass",
  },
  {
    name: "EN: hotel platform confirmation",
    from: "noreply@booking.com",
    subject: "Your booking is confirmed",
    text: "Confirmation number: 3456789012\nCheck-in: 14 March 2027\nTotal price: € 420",
    expect: "booking_confirmation",
    gate: "pass",
  },
  {
    name: "DE: forwarded confirmation (the inner subject counts)",
    from: "me@example.org",
    subject: "WG: Reise",
    text: "---------- Weitergeleitete Nachricht ---------\nVon: Lufthansa <noreply@lufthansa.com>\nBetreff: Ihre Buchungsbestätigung\n\nBuchungsnummer: XK7Q2P\nAbflug 12.12.2026",
    expect: "booking_confirmation",
    gate: "pass",
  },
  {
    name: "EN: e-ticket that carries List-Unsubscribe and Precedence: bulk",
    from: "noreply@airline.example",
    subject: "Your e-ticket receipt",
    text: "Booking reference: QW3RTY\nFRA - JFK on 12 Dec 2026",
    bulk: { listUnsubscribe: true, precedence: "bulk" },
    booking: true,
    expect: "booking_confirmation",
    gate: "pass",
  },
  {
    name: "DE: booking changed",
    from: "service@bahn.example",
    subject: "Ihre Buchung wurde geändert",
    text: "Auftragsnummer: 774512339\nAbfahrt 03.04.2027",
    booking: true,
    expect: "booking_change",
  },
  {
    name: "EN: schedule change",
    from: "noreply@lufthansa.com",
    subject: "Schedule change for your trip",
    text: "Booking reference: XK7Q2P",
    booking: true,
    expect: "booking_change",
  },
  {
    name: "DE: cancellation",
    from: "info@hotel.example",
    subject: "Stornierung Ihrer Reservierung",
    text: "Reservierungsnummer: 99812",
    expect: "booking_cancellation",
  },
  {
    name: "EN: cancellation",
    from: "noreply@airbnb.com",
    subject: "Your reservation has been cancelled",
    text: "Reservation code: HMXK2P4",
    expect: "booking_cancellation",
  },
  {
    name: "DE: Meldeschein",
    from: "rezeption@hotel.example",
    subject: "Meldeschein ausfüllen",
    text: "Bitte füllen Sie vor Ihrer Anreise den Meldeschein aus.",
    expect: "pre_arrival",
  },
  {
    name: "EN: upcoming stay",
    from: "noreply@booking.com",
    subject: "Upcoming stay at Hotel Aurora",
    text: "Your stay starts in 3 days. Confirmation number: 3456789012",
    expect: "pre_arrival",
  },
  {
    name: "DE: bevorstehender Aufenthalt",
    from: "noreply@hotel.example",
    subject: "Ihr bevorstehender Aufenthalt in Lissabon",
    expect: "pre_arrival",
  },
  {
    name: "DE: review request",
    from: "noreply@hotel.example",
    subject: "Wie war Ihr Aufenthalt?",
    text: "Bewerten Sie Ihren Aufenthalt. Buchungsnummer: 99812",
    expect: "review_request",
  },
  {
    name: "EN: review request",
    from: "noreply@booking.com",
    subject: "How was your stay in Lisbon?",
    expect: "review_request",
  },
  {
    name: "DE: Miles & More statement",
    from: "service@miles-and-more.com",
    subject: "Ihr Meilenkontoauszug für November",
    text: "Ihr Meilenstand: 48.120 Meilen",
    expect: "loyalty_statement",
  },
  {
    name: "EN: Miles & More marketing",
    from: "news@mail.miles-and-more.com",
    subject: "Discover new ways to collect",
    text: "Collect miles with our partners. Unsubscribe here.",
    bulk: LIST,
    expect: "loyalty_statement",
  },
  {
    name: "DE: Berge & Meer advert that says Newsletter",
    from: "keine-antwort@berge-meer.de",
    subject: "Traumreisen im Herbst – Ihr Newsletter",
    text: "Reisetermin: 12.05.2027 ab nur 499 €. Jetzt buchen! Newsletter abbestellen",
    bulk: LIST,
    expect: "marketing",
  },
  {
    name: "DE: Berge & Meer advert with a booking word",
    from: "keine-antwort@berge-meer.de",
    subject: "Jetzt Buchung sichern: Frühbucher-Rabatt",
    text: "Angebote ab nur 499 €. Abmelden",
    bulk: LIST,
    expect: "marketing",
  },
  {
    name: "EN: exclusive deals",
    from: "deals@travel.example",
    subject: "Exclusive deals: save 30% on summer trips",
    text: "Book now! Unsubscribe",
    bulk: LIST,
    expect: "marketing",
  },
  {
    name: "DE: Sie haben neue Nachrichten",
    from: "noreply@booking.com",
    subject: "Sie haben neue Nachrichten",
    text: "Ihre Unterkunft hat Ihnen geschrieben.",
    expect: "account_notice",
  },
  {
    name: "EN: new message from your host",
    from: "automated@airbnb.com",
    subject: "You have a new message from your host",
    expect: "account_notice",
  },
  {
    name: "a sender name or no-reply address proves nothing",
    from: "buchung@berge-meer.de",
    subject: "Hallo",
    text: "Schöne Grüße aus dem Reisebüro.",
    expect: "other",
  },
];

function inputOf(f: Fixture): ClassifyInput {
  return {
    from: f.from,
    subject: f.subject,
    bulk: f.bulk ?? {},
    profile: profileOf(f.from, f.booking ?? false),
    text: f.text ?? "",
  };
}

describe("mail classifier — labelled fixtures (DE/EN)", () => {
  it.each(FIXTURES.map((f) => [f.name, f] as const))("%s", (_name, f) => {
    const c = classifyMail(inputOf(f));
    expect(c.mailClass).toBe(f.expect);
    if (f.gate) expect(c.gate).toBe(f.gate);
  });

  it("covers every class in the fixture set", () => {
    const classes = new Set(FIXTURES.map((f) => f.expect));
    expect([...classes].sort()).toEqual(
      [
        "account_notice",
        "booking_cancellation",
        "booking_change",
        "booking_confirmation",
        "loyalty_statement",
        "marketing",
        "other",
        "pre_arrival",
        "review_request",
      ].sort()
    );
  });
});

describe("the creation gate", () => {
  const confirm = (text: string, bulk: BulkHeaders = {}) =>
    classifyMail({
      from: "noreply@airline.example",
      subject: "Ihre Buchungsbestätigung",
      bulk,
      profile: "transactional",
      text,
    });

  it("explicit intent without reservation evidence fails the gate and is never proposed", () => {
    const c = confirm("Danke für Ihr Interesse. Entdecken Sie unsere Angebote.");
    expect(c.gate).toBe("fail");
    expect(decideLive(c, { matched: false, neverNewsletters: true, travel: true })).toEqual({
      action: "exclude",
      reason: "no_booking_evidence",
    });
  });

  it("a reference with spaces, dashes or dots is read whole and normalised for matching", () => {
    expect(
      extractEvidence(null, "Buchungsnummer: AB-12 345\nAnreise 12.12.2026").references[0].value
    ).toBe("AB-12 345");
    expect(normalizeReference("ab-12 345")).toBe("AB12345");
    expect(normalizeReference("AB.12.345")).toBe("AB12345");
  });

  it("an advertised date and price are not evidence; a labelled reference is", () => {
    expect(isCoherent(extractEvidence(null, "Reisen ab nur 499 € am 12.05.2027"))).toBe(false);
    expect(isCoherent(extractEvidence(null, "Buchungsnummer: BITTE warten"))).toBe(false);
    expect(isCoherent(extractEvidence(null, "Buchungsnummer: BM48213"))).toBe(true);
    const evidence = extractEvidence(null, "Ihre PNR: XK7Q2P\nAbflug: 12.12.2026");
    expect(evidence.references[0]).toMatchObject({ value: "XK7Q2P" });
    expect(evidence.references[0].snippet).toContain("PNR");
    expect(evidence.dates[0].value).toBe("12.12.2026");
  });

  it("explicit intent with the details in an attachment passes: the parser reads the attachment", () => {
    const c = classifyMail({
      from: "noreply@airline.example",
      subject: "Ihre Buchungsbestätigung",
      bulk: {},
      profile: "transactional",
      text: "Ihre Unterlagen finden Sie im Anhang.",
      attachments: 1,
    });
    expect(c.gate).toBe("pass");
  });

  it("a confirmation needs neither a price nor a PNR: a labelled date and an itinerary do", () => {
    expect(confirm("Abflug: 12.12.2026\nFRA → JFK").gate).toBe("pass");
  });

  it("a confirmation whose reference an entry carries is attached, not proposed twice", () => {
    const c = confirm("Buchungsnummer: BM48213");
    expect(decideLive(c, { matched: true, neverNewsletters: true, travel: true }).action).toBe(
      "attach"
    );
    expect(decideLive(c, { matched: false, neverNewsletters: true, travel: true }).action).toBe(
      "propose"
    );
  });

  it("change and pre-arrival never create a booking: update or attach when matched, else review", () => {
    const change = classifyMail({
      from: "x@airline.example",
      subject: "Schedule change",
      bulk: {},
      profile: "transactional",
      text: "Booking reference: XK7Q2P",
    });
    expect(decideLive(change, { matched: true, neverNewsletters: true, travel: true }).action).toBe(
      "propose_update"
    );
    expect(decideLive(change, { matched: false, neverNewsletters: true, travel: true })).toEqual({
      action: "exclude",
      reason: "change_unmatched",
    });
    const pre = classifyMail({
      from: "x@hotel.example",
      subject: "Upcoming stay",
      bulk: {},
      profile: "unknown",
      text: "",
    });
    expect(decideLive(pre, { matched: true, neverNewsletters: true, travel: true }).action).toBe(
      "attach"
    );
    expect(decideLive(pre, { matched: false, neverNewsletters: true, travel: true }).reason).toBe(
      "pre_arrival"
    );
  });
});

describe("live intake and scan share one decision", () => {
  /** Exclusions only the live path can make: it reads the body and the reference match. */
  const LIVE_ONLY = ["no_booking_evidence", "change_unmatched"];
  const OPTIONS = [
    { travel: true, present: false },
    { travel: false, present: false },
    { travel: true, present: true },
  ].flatMap((o) => [true, false].map((neverNewsletters) => ({ ...o, neverNewsletters })));

  it.each(FIXTURES.map((f) => [f.name, f] as const))(
    "%s — same verdict on both paths",
    (_name, f) => {
      for (const withText of [true, false]) {
        const c = classifyMail(withText ? inputOf(f) : { ...inputOf(f), text: undefined });
        for (const opts of OPTIONS) {
          const scan = decideScan(c, opts);
          const live = decideLive(c, { ...opts, matched: false, bodyUnreadable: !withText });
          if (scan.action === "exclude") {
            expect(live).toEqual(scan);
          } else {
            expect(live.action === "exclude" && !LIVE_ONLY.includes(live.reason ?? "")).toBe(false);
          }
        }
      }
    }
  );
});

describe("the scan's header-only decision", () => {
  const scan = (from: string, subject: string, bulk: BulkHeaders = {}, never = true) => {
    const profile: SenderProfile = profileOf(from, true);
    const c = classifyMail({ from, subject, bulk, profile });
    expect(c.gate).toBe("unknown");
    return decideScan(c, { neverNewsletters: never, travel: true });
  };

  it("lists a booking-topic mail and excludes what the headers already show to be something else", () => {
    expect(scan("keine-antwort@berge-meer.de", "Berge & Meer, Ihre Buchung", LIST).action).toBe(
      "candidate"
    );
    expect(scan("noreply@booking.com", "Upcoming stay at Hotel Aurora")).toEqual({
      action: "exclude",
      reason: "pre_arrival",
    });
    expect(scan("noreply@booking.com", "Sie haben neue Nachrichten").reason).toBe("account_notice");
    expect(scan("noreply@hotel.example", "Wie war Ihr Aufenthalt?").reason).toBe("review_request");
    expect(scan("keine-antwort@berge-meer.de", "Herbst-Newsletter", LIST).reason).toBe(
      "newsletter"
    );
    expect(scan("service@miles-and-more.com", "Ihr Meilenkontoauszug").reason).toBe("loyalty");
  });

  it("Nie Newsletter off lists a newsletter instead of excluding it", () => {
    expect(scan("keine-antwort@berge-meer.de", "Herbst-Newsletter", LIST, false).action).toBe(
      "candidate"
    );
  });

  it("a subject without booking words is never listed as missing, from any sender (unclear)", () => {
    expect(scan("keine-antwort@berge-meer.de", "Hallo")).toEqual({
      action: "exclude",
      reason: "unclear",
    });
    expect(scan("noreply@lufthansa.com", "LH 400 FRA–JFK")).toEqual({
      action: "exclude",
      reason: "unclear",
    });
  });
});

describe("rule precedence", () => {
  const set = (rules: RuleSet["rules"]): RuleSet => ({ rules });

  it("exact address beats domain, and deny beats allow at the same level", () => {
    const rules = set([
      { effect: "deny", scope: "domain", value: "berge-meer.de", subjectStem: "" },
      { effect: "allow", scope: "address", value: "buchung@berge-meer.de", subjectStem: "" },
    ]);
    expect(ruleVerdict(rules, "buchung@berge-meer.de", "x")).toBe("allow");
    expect(ruleVerdict(rules, "news@berge-meer.de", "x")).toBe("deny");
    expect(ruleVerdict(rules, "news@mail.berge-meer.de", "x")).toBe("deny");
    expect(
      ruleVerdict(
        set([
          { effect: "allow", scope: "domain", value: "a.de", subjectStem: "" },
          { effect: "deny", scope: "domain", value: "a.de", subjectStem: "" },
        ]),
        "x@a.de",
        "s"
      )
    ).toBe("deny");
  });

  it("a subject-scoped rule applies to that subject stem only (numbers do not matter)", () => {
    const rules = set([
      {
        effect: "deny",
        scope: "address",
        value: "keine-antwort@berge-meer.de",
        subjectStem: subjectStem("Angebote der Woche KW 12"),
      },
    ]);
    expect(ruleVerdict(rules, "keine-antwort@berge-meer.de", "Angebote der Woche KW 13")).toBe(
      "deny"
    );
    expect(ruleVerdict(rules, "keine-antwort@berge-meer.de", "Berge & Meer, Ihre Buchung")).toBe(
      null
    );
  });
});
