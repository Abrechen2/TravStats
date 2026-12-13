import { withDefaults } from "../choices";
import { clocksNear } from "../domains/legacyDocumentClocks";
import { needsAttention } from "../collect";
import { legacyFlightCandidate, batchVerdicts, batchKeyOf } from "../domains/legacyFlights";
import type { Row } from "../domains/flightShared";
import type { Candidate } from "../types";

/**
 * The card's rules of 2026-12-13 as pure checks (invented flights): what is never asked, which
 * reading an unpicked legacy flight gets and why, and what a placeholder is.
 */

const d = (s: string) => new Date(s);
const flight = (over: Record<string, unknown> = {}): Row =>
  ({
    id: "f1",
    userId: "u1",
    flightNumber: "XX100",
    dataSource: "email_import",
    createdAt: d("2026-04-12T08:00:00Z"),
    timeUnconfirmed: false,
    depIata: "FRA",
    arrIata: "JFK",
    depName: "Frankfurt",
    arrName: "New York",
    depTimeSemantics: "LEGACY_FAKE_UTC",
    arrTimeSemantics: "LEGACY_FAKE_UTC",
    depTimezone: "Europe/Berlin",
    arrTimezone: "America/New_York",
    depLat: 50.03,
    depLon: 8.57,
    arrLat: 40.64,
    arrLon: -73.78,
    departureTime: d("2026-04-10T10:00:00Z"),
    arrivalTime: d("2026-04-10T12:45:00Z"),
    ...over,
  }) as unknown as Row;

const evidenceOf = (c: Candidate | null) => c?.evidence as Record<string, unknown>;

describe("zone card defaults", () => {
  it("never asks about entries without a place, a time or a sea clock, nor about the future", () => {
    const c = (action: string, exception: string | null, days: string[]) =>
      ({ action, exception, days }) as unknown as Candidate;
    for (const e of ["no_place", "sea_day", "no_instant", "date_only"])
      expect(needsAttention(c("report", e, ["2026-01-01"]), "2026-12-13")).toBe(false);
    expect(needsAttention(c("write", null, ["2027-01-01"]), "2026-12-13")).toBe(false);
    expect(needsAttention(c("write", null, ["2026-12-01"]), "2026-12-13")).toBe(true);
    expect(needsAttention(c("report", "classification_conflict", []), "2026-12-13")).toBe(true);
  });

  it("the flight time decides when exactly one reading fits, and the route is on the row", () => {
    const c = legacyFlightCandidate(flight(), new Map());
    expect(c?.action).toBe("ask");
    expect(evidenceOf(c)).toMatchObject({
      defaultKey: "reading:wall",
      basis: "flightTime",
      unverified: true,
      route: { flightNumber: "XX100", dep: { iata: "FRA" }, arr: { iata: "JFK" } },
    });
  });

  it("a reliable sibling of the same number outranks everything", () => {
    const c = legacyFlightCandidate(
      flight(),
      new Map(),
      [],
      [{ day: "2026-03-01", depUtc: "10:05" }]
    );
    expect(evidenceOf(c)).toMatchObject({ defaultKey: "reading:utc", basis: "sibling" });
  });

  it("an undecidable flight takes its batch's reading, else keeps the displayed time", () => {
    // Frankfurt–Rome: 10:00→12:00 as wall or as UTC both fit the distance.
    const rome = flight({
      arrTimezone: "Europe/Rome",
      arrLat: 41.8,
      arrLon: 12.25,
      arrivalTime: d("2026-04-10T12:00:00Z"),
    });
    expect(evidenceOf(legacyFlightCandidate(rome, new Map()))).toMatchObject({
      defaultKey: "reading:wall",
      basis: "kept",
    });
    expect(evidenceOf(legacyFlightCandidate(rome, new Map(), [], [], "utc"))).toMatchObject({
      defaultKey: "reading:utc",
      basis: "batch",
    });
  });

  it("a batch reading comes only from decisive flights that agree", () => {
    const decisive = flight();
    const other = flight({ id: "f2", createdAt: d("2026-05-01T08:00:00Z") });
    const verdicts = batchVerdicts([decisive, other], new Map());
    expect(verdicts.get(batchKeyOf(decisive))).toBe("wall");
    expect(verdicts.get(batchKeyOf(other))).toBe("wall");
    const clash = flight({
      id: "f3",
      departureTime: d("2026-04-10T08:00:00Z"),
      arrivalTime: d("2026-04-11T05:00:00Z"),
    });
    expect(batchVerdicts([decisive, clash], new Map()).get(batchKeyOf(decisive))).toBeNull();
  });

  it("a typed placeholder is listed, never decided", () => {
    const c = legacyFlightCandidate(
      flight({ dataSource: "manual", arrivalTime: null, departureTime: d("2006-05-01T20:00:00Z") }),
      new Map()
    );
    expect(c?.action).toBe("report");
    expect(evidenceOf(c)).toMatchObject({ placeholder: true, unverified: true });
  });

  it("an unpicked ask gets its default, a pick wins, keep leaves it", () => {
    const rows = [
      {
        id: "a",
        action: "ask",
        proposal: { evidence: { defaultKey: "reading:utc" }, options: [{}] },
      },
      {
        id: "b",
        action: "ask",
        proposal: { evidence: { defaultKey: "reading:wall" }, options: [{}] },
      },
      {
        id: "c",
        action: "ask",
        proposal: { evidence: { defaultKey: "reading:wall" }, options: [{}] },
      },
    ];
    expect(withDefaults(rows, { b: "reading:utc", c: "keep" })).toEqual({
      a: "reading:utc",
      b: "reading:utc",
    });
  });

  it("a filed document that prints one reading's departure clock decides it", () => {
    // Frankfurt–Rome: both readings fit, the stored 10:00 is a wall clock (as UTC it reads 12:00).
    const rome = flight({
      arrTimezone: "Europe/Rome",
      arrLat: 41.8,
      arrLon: 12.25,
      arrivalTime: d("2026-04-10T12:00:00Z"),
    });
    const utcClock = legacyFlightCandidate(rome, new Map(), [], [], null, ["12:00", "14:00"]);
    expect(evidenceOf(utcClock)).toMatchObject({ defaultKey: "reading:utc", basis: "document" });
    const wallClock = legacyFlightCandidate(rome, new Map(), [], [], null, ["10:00"]);
    expect(evidenceOf(wallClock)).toMatchObject({ defaultKey: "reading:wall", basis: "document" });
    // A document naming a clock neither reading gives (LH2192) decides nothing and is flagged.
    const other = legacyFlightCandidate(rome, new Map(), [], [], null, ["11:30"]);
    expect(evidenceOf(other)).toMatchObject({ basis: "kept", documentsContradict: true });
  });

  it("reads the clocks printed next to the flight number, in both mail and invoice styles", () => {
    const text = `Ihr Flug LH 2192 am 24.08.2023\nAbflug 12:10 Uhr München, Ankunft 13.25 Uhr Bremen\n${"x".repeat(900)}\nSupport 08:00`;
    expect(clocksNear(text, "LH2192")).toEqual(["12:10", "13:25"]);
    expect(clocksNear(text, "LH999")).toEqual([]);
    // The clock of a mail's own Date line is when it was sent.
    expect(
      clocksNear("Datum: Mon, 13 Nov 2023 18:49:12 +0100\nBetreff: LH99 annulliert", "LH99")
    ).toEqual([]);
  });
});
