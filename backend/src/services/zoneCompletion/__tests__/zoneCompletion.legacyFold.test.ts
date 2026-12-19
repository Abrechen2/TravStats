import { resolvePicks } from "../choices";
import { legacyFlightCandidate } from "../domains/legacyFlights";
import type { Row } from "../domains/flightShared";
import { d } from "./fixture";

/**
 * forgejo#446 finding 5: a legacy flight whose wall clock falls in the repeated autumn hour used to
 * carry only a note. The card now offers both occurrences as answers, and a pick must be one of
 * the two real instants the server computed — anything else is refused. Invented flight.
 */

const row = {
  id: "f-fold",
  userId: "u",
  flightNumber: "XX447",
  dataSource: "email_import",
  createdAt: d("2026-10-20T08:00:00Z"),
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
  // 02:30 in Frankfurt happens twice on 2026-10-25: 00:30Z (+02:00) and 01:30Z (+01:00).
  departureTime: d("2026-10-25T02:30:00Z"),
  arrivalTime: d("2026-10-25T05:15:00Z"),
} as unknown as Row;

describe("zone completion: a legacy flight in the repeated hour offers both occurrences (forgejo#446 finding 5)", () => {
  it("offers the first and the second 02:30 as two wall answers with their real instants", () => {
    const c = legacyFlightCandidate(row, new Map());
    const walls = (c?.options ?? []).filter((o) => o.reading === "wall");
    expect(walls.map((o) => [o.key, o.fold])).toEqual([
      ["reading:wall", "earlier"],
      ["reading:wall|fold:later", "later"],
    ]);
    expect(walls.map((o) => o.values.departureTime)).toEqual([
      "2026-10-25T00:30:00.000Z",
      "2026-10-25T01:30:00.000Z",
    ]);
    // The arrival is not in a repeated hour: both answers give it the same instant.
    expect(walls[0].values.arrivalTime).toBe(walls[1].values.arrivalTime);
  });

  it("refuses a pick that names neither occurrence", () => {
    const c = legacyFlightCandidate(row, new Map());
    const rows = [{ id: "r1", action: "ask", proposal: { options: c?.options, evidence: {} } }];
    expect(resolvePicks(rows, { r1: "reading:wall|fold:later" })?.[0].option.fold).toBe("later");
    expect(resolvePicks(rows, { r1: "reading:wall|fold:third" })).toBeNull();
  });

  it("offers no second occurrence for a flight outside the repeated hour", () => {
    const plain = { ...row, departureTime: d("2026-10-24T10:00:00Z") } as unknown as Row;
    const keys = legacyFlightCandidate(plain, new Map())?.options?.map((o) => o.key);
    expect(keys).toEqual(["reading:wall", "reading:utc"]);
  });

  it("takes each end's pass on its own: 02:45 before the change and 02:40 after is 55 minutes", () => {
    // Frankfurt to Berlin on 2026-10-25: both clocks are in the repeated hour.
    const short = {
      ...row,
      arrIata: "BER",
      arrName: "Berlin",
      arrTimezone: "Europe/Berlin",
      arrLat: 52.36,
      arrLon: 13.5,
      departureTime: d("2026-10-25T02:45:00Z"),
      arrivalTime: d("2026-10-25T02:40:00Z"),
    } as unknown as Row;
    const c = legacyFlightCandidate(short, new Map());
    const walls = (c?.options ?? []).filter((o) => o.reading === "wall");
    const minutes = walls.map(
      (o) =>
        (new Date(String(o.values.arrivalTime)).getTime() -
          new Date(String(o.values.departureTime)).getTime()) /
        60_000
    );
    // No answer ends before it starts, and the real 55 minutes is among them.
    expect(minutes.every((m) => m >= 0)).toBe(true);
    expect(minutes).toContain(55);
    expect(walls.map((o) => o.key)).toContain("reading:wall|fold:arr-later");
    // The default is an answer that exists on the card.
    expect(c?.options?.map((o) => o.key)).toContain(
      c?.proposal?.key ?? "reading:wall|fold:arr-later"
    );
  });
});
