import { describe, expect, it } from "vitest";
import type { Passport, PassportCountry } from "../../../types/passport";
import {
  EVIDENCE_STATE_TOKEN,
  countryViews,
  evidenceStates,
  pickerYears,
  visibleCards,
} from "../passportView";

const row = (over: Partial<PassportCountry>): PassportCountry => ({
  code: "DE",
  continent: "Europe",
  entries: 1,
  firstYear: 2020,
  lastYear: 2024,
  airports: [],
  isHome: false,
  isNew: false,
  evidence: "flight",
  tier: "visited",
  kinds: ["flight"],
  hasUndatedEvidence: false,
  daysPresent: 3,
  groundTime: { state: "notApplicable" },
  counted: true,
  ...over,
});

const passport = (
  countries: PassportCountry[],
  unconfirmed: Passport["unconfirmedCountries"] = []
): Passport =>
  ({
    summary: { firstStampYear: 2019 } as Passport["summary"],
    countries,
    unconfirmedCountries: unconfirmed,
    continents: [],
    groups: [
      { key: "europe", continents: ["Europe"] },
      { key: "asia", continents: ["Asia"] },
    ],
    stamps: [],
  }) as Passport;

const obs = (code: string) => ({
  code,
  source: "travtrack" as const,
  reason: "ground-unconfirmed" as const,
  observedDays: 2,
  pointCount: 40,
  firstDate: "2025-02-10",
  lastDate: "2025-02-11",
});

describe("passport evidence colours (passport-weltbilanz)", () => {
  it("colours a visited row Besucht, a ground-only row Nur Umstieg and a track-only country Prüfen", () => {
    const states = evidenceStates(
      countryViews(
        passport(
          [
            row({ code: "DE" }),
            row({ code: "QA", tier: "connection", counted: false, visited: false }),
          ],
          [obs("NE")]
        )
      )
    );
    expect(Object.fromEntries(states)).toEqual({ DE: "visited", QA: "transfer", NE: "review" });
    expect(EVIDENCE_STATE_TOKEN).toEqual({ visited: "accent", transfer: "info", review: "bad" });
  });

  it("never paints a confirmed country as Prüfen, even if the server still listed it", () => {
    const views = countryViews(passport([row({ code: "MG", continent: "Africa" })], [obs("MG")]));
    expect(views.map((v) => [v.code, v.state])).toEqual([["MG", "visited"]]);
  });

  it("keeps an undecided visit apart from a decided transfer", () => {
    const [view] = countryViews(
      passport([
        row({
          code: "TH",
          tier: "connection",
          counted: false,
          visited: false,
          visitUncertain: true,
        }),
      ])
    );
    expect(view).toMatchObject({ state: "transfer", uncertain: true });
  });

  it("marks a track-only ground contact as 'Track: Aufenthalt'", () => {
    const [view] = countryViews(
      passport([
        row({ code: "TD", kinds: ["track"], tier: "transited", counted: false, visited: false }),
      ])
    );
    expect(view).toMatchObject({ state: "transfer", trackStay: true });
  });
});

describe("passport country cards", () => {
  const views = countryViews(
    passport([
      row({ code: "DE", daysPresent: 30, lastDate: "2024-01-01", firstDate: "2010-01-01" }),
      row({
        code: "JP",
        continent: "Asia",
        daysPresent: 5,
        lastDate: "2025-01-01",
        firstDate: "2025-01-01",
      }),
    ])
  );
  const groups = passport([]).groups;
  const name = (c: string) => c;

  it("filters by continent and sorts by most recent, days or first visit", () => {
    expect(visibleCards(views, groups, "asia", "recent", name).map((v) => v.code)).toEqual(["JP"]);
    expect(visibleCards(views, groups, "all", "recent", name).map((v) => v.code)).toEqual([
      "JP",
      "DE",
    ]);
    expect(visibleCards(views, groups, "all", "days", name).map((v) => v.code)).toEqual([
      "DE",
      "JP",
    ]);
    expect(visibleCards(views, groups, "all", "first", name).map((v) => v.code)).toEqual([
      "DE",
      "JP",
    ]);
  });

  it("offers every year from the first evidence to now, newest first", () => {
    expect(pickerYears(passport([]), 2022)).toEqual([2022, 2021, 2020, 2019]);
  });
});
