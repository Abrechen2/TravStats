import { buildPassport } from "../passport";
import { deriveMilestones, nextMilestones, type PassportTrip } from "../passportInsights";
import type { CountryDayRow } from "../trackEvidence";
import type { EvidenceInput } from "../../../shared/countryEvidence";
import type { Continent } from "../../../utils/continents";

const NOW = new Date("2026-10-13T12:00:00Z");
const track = (date: string, countryCode: string): CountryDayRow => ({
  date,
  countryCode,
  pointCount: 40,
  airportPointCount: 0,
  partialWindow: false,
  source: "travtrack",
});
const place = (isoCountryCode: string, at: string) => ({ isoCountryCode, at: new Date(at) });
const build = (
  places: Array<{ isoCountryCode: string; at: Date }>,
  rows: CountryDayRow[],
  extras: Parameters<typeof buildPassport>[16] = {}
) =>
  buildPassport([], new Map(), [], NOW, [], places, [], undefined, rows, [], [], "UTC", [], [], [], undefined, extras); // prettier-ignore

describe("passport-weltbilanz: unconfirmed track countries", () => {
  it("does not list Madagascar as unconfirmed when a visit already confirms it (owner report)", () => {
    const p = build([place("MG", "2026-07-02T10:00:00Z")], [track("2026-07-01", "MG"), track("2026-07-02", "MG")]); // prettier-ignore
    expect(p.countries.map((c) => c.code)).toEqual(["MG"]);
    expect(p.unconfirmedCountries).toEqual([]);
  });

  it("confirms a track-only country through a 2 h ground contact (Track: Aufenthalt)", () => {
    const p = build([], [track("2026-07-01", "TD")], {
      groundContacts: [{ code: "TD", day: "2026-07-01", minutes: 120 }],
    });
    expect(p.unconfirmedCountries).toEqual([]);
    expect(p.countries[0]).toMatchObject({
      code: "TD",
      kinds: ["track"],
      tier: "transited",
      groundPresence: true,
      visited: false,
      daysPresent: 1,
    });
  });

  it("never raises the visited count from a track dwell, however long (owner 2026-11-29)", () => {
    const days = ["2026-07-01", "2026-07-02", "2026-07-03"];
    const p = build(
      [],
      days.map((d) => track(d, "TD")),
      {
        groundContacts: days.map((day) => ({ code: "TD", day, minutes: 1440 })),
      }
    );
    expect(p.summary.visitedCountries).toBe(0);
    expect(p.summary.groundCountries).toBe(1);
    expect(p.insights.milestones).toEqual([]);
    expect(p.countries[0]).toMatchObject({ code: "TD", visited: false, counted: false });
  });

  it("keeps an overflight country (no ground contact) on the review list", () => {
    const p = build([], [track("2026-07-01", "TD")]);
    expect(p.countries).toEqual([]);
    expect(p.unconfirmedCountries.map((c) => c.code)).toEqual(["TD"]);
  });
});

describe("passport-weltbilanz: insights", () => {
  it("counts days abroad, first/last day and trips per country", () => {
    const trips: PassportTrip[] = [
      { id: "t1", name: "Lisboa", startDay: "2025-03-01", endDay: "2025-03-05" },
    ];
    const p = buildPassport(
      [],
      new Map(),
      [],
      NOW,
      [],
      [
        place("PT", "2025-03-02T10:00:00Z"),
        place("PT", "2025-03-04T10:00:00Z"),
        place("DE", "2025-03-06T10:00:00Z"),
      ],
      [],
      undefined,
      [],
      [],
      [],
      "UTC",
      [],
      ["DE"],
      [],
      undefined,
      { trips } // prettier-ignore
    );
    expect(p.insights.daysAbroad).toBe(2);
    expect(p.insights.daysAbroadThisYear).toBe(0);
    expect(p.countries.find((c) => c.code === "PT")).toMatchObject({
      firstDate: "2025-03-02",
      lastDate: "2025-03-04",
      trips: 1,
    });
    expect(p.insights.countriesByYear).toEqual([{ year: 2025, count: 2 }]);
  });
});

describe("passport-weltbilanz: an excluded country leaves the insights", () => {
  it("drops its days abroad and moves its continent milestone to the next visit", () => {
    const places = [place("JP", "2020-01-02T10:00:00Z"), place("TH", "2021-05-02T10:00:00Z")];
    const p = build(places, [], { excludedCountries: new Set(["JP"]) });
    expect(p.insights.daysAbroad).toBe(1);
    const asia = p.insights.milestones.find((m) => m.kind === "continent");
    expect(asia).toMatchObject({ countryCode: "TH", date: "2021-05-02" });
  });
});

describe("passport-weltbilanz: milestones", () => {
  const continent: Record<string, Continent> = {
    DE: "Europe",
    FR: "Europe",
    US: "North America",
    JP: "Asia",
  };
  const codes = ["DE", "FR", "AT", "CH", "IT", "ES", "PT", "NL", "BE", "US", "JP"];
  const inputs: EvidenceInput[] = codes.map((code, i) => ({
    country: code,
    kind: code === "JP" ? "lodging" : "flight",
    tier: "visited",
    at: new Date(Date.UTC(2010 + i, 4, 1)),
  }));
  const trips: PassportTrip[] = [
    { id: "us", name: "USA", startDay: "2019-04-20", endDay: "2019-05-10" },
    { id: "long", name: "Weltreise", startDay: "2022-01-01", endDay: "2022-03-01" },
  ];
  const milestones = deriveMilestones({
    inputs,
    counted: new Set(codes),
    continentOf: (c) => continent[c] ?? "Europe",
    stamps: [],
    flights: [],
    homeIatas: [],
    trips,
    today: "2026-10-13",
  });

  it("dates the first country outside Europe from its evidence and links the trip", () => {
    expect(milestones.find((m) => m.kind === "firstOutsideEurope")).toMatchObject({
      countryCode: "US",
      date: "2019-05-01",
      evidence: "flight",
      tripId: "us",
      tripName: "USA",
    });
  });

  it("names the 10th country and each new continent in order", () => {
    expect(milestones.find((m) => m.kind === "countryCount" && m.n === 10)).toMatchObject({ countryCode: "US" }); // prettier-ignore
    expect(milestones.find((m) => m.kind === "countryCount" && m.n === 25)).toBeUndefined();
    expect(milestones.filter((m) => m.kind === "continent").map((m) => [m.n, m.continent])).toEqual(
      [
        [1, "Europe"],
        [2, "North America"],
        [3, "Asia"],
      ]
    );
  });

  it("never takes a planned trip as the longest", () => {
    const planned = deriveMilestones({
      inputs: [],
      counted: new Set(),
      continentOf: () => null,
      stamps: [],
      flights: [],
      homeIatas: [],
      trips: [
        { id: "p", name: "Plan", startDay: "2020-01-01", endDay: "2021-01-01", status: "planned" },
      ],
      today: "2026-10-13",
    });
    expect(planned.find((m) => m.kind === "longestTrip")).toBeUndefined();
  });

  it("finds the longest completed trip", () => {
    expect(milestones.find((m) => m.kind === "longestTrip")).toMatchObject({ tripId: "long", days: 60 }); // prettier-ignore
  });

  it("dates no milestone from an undated record", () => {
    const undated = deriveMilestones({
      inputs: [{ country: "US", kind: "place", tier: "visited", at: null }],
      counted: new Set(["US"]),
      continentOf: () => "North America",
      stamps: [],
      flights: [],
      homeIatas: [],
      trips: [],
      today: "2026-10-13",
    });
    expect(undated).toEqual([]);
  });

  it("names the next milestones still open", () => {
    expect(nextMilestones(11, 42, new Set<Continent>(["Europe", "Asia"]))).toEqual([
      { kind: "countryCount", target: 25, current: 11 },
      { kind: "continent", continents: ["Africa", "Antarctica", "North America", "Oceania", "South America"] }, // prettier-ignore
      { kind: "airportCount", target: 50, current: 42 },
    ]);
  });
});
