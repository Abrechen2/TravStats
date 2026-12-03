import { describe, expect, it } from "@jest/globals";

import { businessSourceOf, visitTypeOf } from "../purposeEvidence";
import {
  businessTripName,
  judgeCandidate,
  type Candidate,
  type GateContext,
  type PurposeEvidence,
} from "../purposeGate";
import type { PresenceEntry } from "../types";

/**
 * Trip suggestions by purpose (spec 2026-12-01), the pure part: class, switches,
 * the backed-night rule and the business name.
 */

const ALL_ON = {
  business: { enabled: true, requireEvidence: false },
  private: { enabled: true },
};
const OWNER = {
  business: { enabled: true, requireEvidence: true },
  private: { enabled: false },
};

const ctx = (over: Partial<GateContext> = {}): GateContext => ({
  purposes: OWNER,
  evidence: [],
  travTrackNights: new Set(),
  language: "de",
  ...over,
});

const entry = (over: Partial<PresenceEntry> & { key: string }): PresenceEntry => ({
  domain: "lodging",
  id: over.key,
  tripId: null,
  linkable: true,
  state: "happened",
  startDay: "2026-11-10",
  endDay: "2026-11-11",
  points: [],
  nights: [],
  label: over.key,
  city: null,
  country: "DE",
  ...over,
});

const hotel = (day: string, city: string, purpose: string | null = null) =>
  entry({
    key: `lodging:${day}`,
    startDay: day,
    endDay: day,
    nights: [day],
    city,
    purpose,
  });

const visit = (day: string, city: string, purpose: string | null, category = "other") =>
  entry({
    key: `place:${day}:${city}`,
    domain: "place",
    startDay: day,
    endDay: day,
    city,
    purpose,
    placeCategory: category,
  });

const backed = (
  day: string,
  town: string | null,
  over: Partial<PurposeEvidence> = {}
): PurposeEvidence => ({
  day,
  startMs: Date.parse(`${day}T09:00:00Z`),
  source: "calendar",
  town,
  visitType: null,
  customer: null,
  ...over,
});

const run = (startDay: string, endDay: string, members: PresenceEntry[] = []): Candidate => ({
  startDay,
  endDay,
  members,
  newTrip: true,
});

describe("purpose gate — switches", () => {
  it("private off drops an unevidenced run, and counts it", () => {
    const v = judgeCandidate(run("2026-11-10", "2026-11-12", [hotel("2026-11-10", "Rom")]), ctx());
    expect(v).toEqual({ show: false, hidden: "private" });
  });

  it("private on shows an unevidenced run undecorated", () => {
    const v = judgeCandidate(
      run("2026-11-10", "2026-11-12", [hotel("2026-11-10", "Rom")]),
      ctx({ purposes: ALL_ON })
    );
    expect(v).toEqual({ show: true, meta: null });
  });

  it("a business candidate without a business-ruled event makes no card", () => {
    // Imported business entries are data, not evidence (owner, 2026-12-01).
    const v = judgeCandidate(
      run("2026-11-10", "2026-11-12", [hotel("2026-11-10", "Sonthofen", "business")]),
      ctx()
    );
    expect(v).toEqual({ show: false, hidden: "noEvidence" });
  });

  it("business switched off hides a backed run as business", () => {
    const v = judgeCandidate(
      run("2026-11-10", "2026-11-12", [hotel("2026-11-10", "Sonthofen")]),
      ctx({
        purposes: { ...OWNER, business: { enabled: false, requireEvidence: true } },
        evidence: [backed("2026-11-10", "Sonthofen")],
      })
    );
    expect(v).toEqual({ show: false, hidden: "business" });
  });

  it("evidence one day before the run still backs it (customer visit on departure morning)", () => {
    const v = judgeCandidate(
      run("2026-11-10", "2026-11-12", [hotel("2026-11-10", "Sonthofen")]),
      ctx({ evidence: [backed("2026-11-09", "Sonthofen")] })
    );
    expect(v.show).toBe(true);
  });

  it("an unreadable calendar makes the evidence unknown: the run is shown undecorated, not hidden", () => {
    const run1 = run("2026-11-10", "2026-11-12", [hotel("2026-11-10", "Sonthofen")]);
    // known and none: hidden (private is off)
    expect(judgeCandidate(run1, ctx())).toEqual({ show: false, hidden: "private" });
    // unknown: shown, no business decoration
    expect(judgeCandidate(run1, ctx({ calendarUnknown: true }))).toEqual({
      show: true,
      meta: null,
    });
  });

  it("evidence two days away does not", () => {
    const v = judgeCandidate(
      run("2026-11-10", "2026-11-12", [hotel("2026-11-10", "Sonthofen")]),
      ctx({ evidence: [backed("2026-11-14", "Sonthofen")] })
    );
    expect(v).toEqual({ show: false, hidden: "private" });
  });
});

describe("purpose gate — a trip needs a backed night", () => {
  it("a customer 90 km away on three consecutive days from home makes no trip", () => {
    const days = ["2026-11-10", "2026-11-11", "2026-11-12"];
    const v = judgeCandidate(
      run(
        days[0],
        days[2],
        days.map((d) => visit(d, "Augsburg", "business", "customer"))
      ),
      ctx({ evidence: days.map((d) => backed(d, "Augsburg")) })
    );
    expect(v).toEqual({ show: false, hidden: null });
  });

  it("a hotel night between two customer days makes one", () => {
    const v = judgeCandidate(
      run("2026-11-10", "2026-11-11", [hotel("2026-11-10", "Sonthofen", "business")]),
      ctx({ evidence: [backed("2026-11-10", "Sonthofen"), backed("2026-11-11", "Landeck")] })
    );
    expect(v.show).toBe(true);
  });

  it("a night TravTrack saw away backs it too", () => {
    const v = judgeCandidate(
      run("2026-11-10", "2026-11-11"),
      ctx({
        evidence: [backed("2026-11-10", "Sonthofen")],
        travTrackNights: new Set(["2026-11-10"]),
      })
    );
    expect(v.show).toBe(true);
  });

  it("widening an existing trip needs no night of its own", () => {
    const v = judgeCandidate(
      { ...run("2026-11-10", "2026-11-10"), newTrip: false },
      ctx({ evidence: [backed("2026-11-10", "Sonthofen")] })
    );
    expect(v.show).toBe(true);
  });
});

describe("purpose gate — name and category", () => {
  const meta = (members: PresenceEntry[], evidence: PurposeEvidence[]) => {
    const v = judgeCandidate(run("2026-11-10", "2026-11-13", members), ctx({ evidence }));
    if (!v.show || !v.meta) throw new Error("expected a business card");
    return v.meta;
  };

  it("names the towns in time order, deduplicated, with the visit type", () => {
    const m = meta(
      [hotel("2026-11-10", "Sonthofen", "business")],
      [
        backed("2026-11-10", "Bad Hindelang", { visitType: "Wartung", customer: "Kunde A" }),
        backed("2026-11-11", "Sonthofen", { visitType: "Wartung", customer: "Kunde B" }),
        backed("2026-11-12", "Landeck", { visitType: "Montage", source: "plugin" }),
      ]
    );
    expect(m.name).toBe("Dienstreise Bad Hindelang – Sonthofen – Landeck: Wartung/Montage");
    expect(m.evidence).toEqual({ calendar: 2, plugin: 1 });
    expect(m.visitTypes).toEqual(["Wartung", "Montage"]);
    // The customer is on the card, never in the name (owner, 2026-12-01).
    expect(m.customers).toEqual(["Kunde A", "Kunde B"]);
    expect(m.name).not.toContain("Kunde");
    expect(m.purpose).toBe("business");
  });

  it("shows at most three towns, then +N", () => {
    expect(businessTripName(["A", "B", "C", "D", "E"], [], "de")).toBe("Dienstreise A – B – C +2");
  });

  it("picks the most frequent visit type first, at most two", () => {
    const m = meta(
      [hotel("2026-11-10", "X", "business")],
      [
        backed("2026-11-10", "X", { visitType: "Schulung" }),
        backed("2026-11-11", "X", { visitType: "Wartung" }),
        backed("2026-11-12", "X", { visitType: "Wartung" }),
        backed("2026-11-13", "X", { visitType: "Audit" }),
      ]
    );
    expect(m.visitTypes).toEqual(["Wartung", "Schulung"]);
    expect(m.name).toBe("Dienstreise X: Wartung/Schulung");
  });

  it("writes the name in English for an English account", () => {
    expect(businessTripName(["Sonthofen"], ["Service"], "en")).toBe(
      "Business trip Sonthofen: Service"
    );
  });

  it("caps the name at 80 characters", () => {
    const long = businessTripName(["A".repeat(40), "B".repeat(40)], [], "de");
    expect(long.length).toBe(80);
  });

  it("a restaurant does not block category=business", () => {
    const m = meta(
      [
        hotel("2026-11-10", "Sonthofen", "business"),
        visit("2026-11-11", "Sonthofen", "private", "restaurant"),
      ],
      [backed("2026-11-10", "Sonthofen")]
    );
    expect(m.purpose).toBe("business");
    expect(m.mixed).toBeUndefined();
  });

  it("a mixed trip omits the category", () => {
    const m = meta(
      [hotel("2026-11-10", "Sonthofen", "business"), hotel("2026-11-12", "Lindau", "private")],
      [backed("2026-11-10", "Sonthofen")]
    );
    expect(m.mixed).toBe(true);
    expect(m.purpose).toBeUndefined();
  });

  it("a run backed only by evidence, with no entries, is a business trip", () => {
    const v = judgeCandidate(
      run("2026-11-10", "2026-11-11"),
      ctx({
        evidence: [backed("2026-11-10", "Sonthofen")],
        travTrackNights: new Set(["2026-11-10"]),
      })
    );
    expect(v).toMatchObject({
      show: true,
      meta: { purpose: "business", name: "Dienstreise Sonthofen" },
    });
  });
});

describe("purpose evidence — what backs a visit", () => {
  it("an event without a rule is not evidence", () => {
    expect(businessSourceOf({ calendar: { title: "Kunde Meier", match: "geocoded" } })).toBeNull();
  });

  it("a finding's calendar copy is not read: the calendar itself is (purposeEvidence.calendar)", () => {
    expect(
      businessSourceOf({ calendar: { rule: { id: "r", kind: "calendar", purpose: "business" } } })
    ).toBeNull();
  });

  it("an event under a private rule is not", () => {
    expect(
      businessSourceOf({
        calendar: { rule: { id: "r", kind: "calendar", purpose: "private" } },
        suggestedPurpose: "private",
        suggestedPurposeFrom: "calendar",
      })
    ).toBeNull();
  });

  it("a plugin's business answer is", () => {
    expect(
      businessSourceOf({ suggestedPurpose: "business", suggestedPurposeFrom: "plugin:p1" })
    ).toBe("plugin");
  });

  it("a business purpose from anywhere else is not", () => {
    expect(businessSourceOf({ suggestedPurpose: "business", suggestedPurposeFrom: "llm" })).toBe(
      null
    );
  });

  it("reads the keyword rule's visit type", () => {
    expect(visitTypeOf({ calendar: { visitType: " Wartung " } })).toBe("Wartung");
    expect(visitTypeOf({ calendar: {} })).toBeNull();
  });
});
