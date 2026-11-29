import { describe, it, expect, beforeEach, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import type { Passport, PassportCountry } from "../../types/passport";

vi.mock("../../components/Passport/PassportWorldMap", () => ({
  default: ({ views }: { views: Array<{ code: string; state: string }> }) => (
    <ul data-testid="map-stub">
      {views.map((v) => (
        <li key={v.code}>{`${v.code}:${v.state}`}</li>
      ))}
    </ul>
  ),
}));
vi.mock("../../hooks/useEnabledDomains", () => ({
  useEnabledDomains: () => ({ enabled: ["flight"], isEnabled: () => true }),
}));
vi.mock("../../components/NavigationBar", () => ({
  default: () => <div data-testid="nav-stub" />,
}));
const getPassportMock = vi.fn();
const getCountryDetailMock = vi.fn();
vi.mock("../../lib/api", () => ({
  statsApi: {
    getPassport: (year?: number) => getPassportMock(year),
    getCountryDetail: (code: string) => getCountryDetailMock(code),
  },
}));

import PassportPage from "../PassportPage";

/** The redesigned page (passport-weltbilanz) over a seeded payload. */
const country = (over: Partial<PassportCountry>): PassportCountry => ({
  code: "PT",
  continent: "Europe",
  entries: 0,
  firstYear: 2023,
  lastYear: 2023,
  airports: [],
  isHome: false,
  isNew: false,
  evidence: "lodging",
  tier: "slept",
  kinds: ["lodging"],
  hasUndatedEvidence: false,
  daysPresent: 4,
  groundTime: { state: "notApplicable" },
  counted: true,
  visited: true,
  trips: 1,
  places: 3,
  firstDate: "2023-08-01",
  lastDate: "2023-08-04",
  ...over,
});

const seeded: Passport = {
  summary: {
    countries: 2,
    visitedCountries: 2,
    groundCountries: 3,
    countriesTotal: 3,
    legacyCountries: 2,
    countryThreshold: "visited",
    airports: 12,
    entries: 9,
    continentsVisited: 2,
    continentsTotal: 7,
    firstStampYear: 2023,
    newThisYear: 1,
    byEvidence: { flight: 0, port: 0, place: 0, lodging: 2, rail: 0, roadtrip: 0, track: 1 },
    byTier: { slept: 2, visited: 0, transited: 1, connection: 0 },
  },
  countries: [
    country({}),
    country({
      code: "JP",
      continent: "Asia",
      firstDate: "2024-04-01",
      lastDate: "2024-04-03",
      isNew: true,
    }),
    country({ code: "TD", continent: "Africa", kinds: ["track"], evidence: "track", tier: "transited", counted: false, visited: false, trips: 0 }), // prettier-ignore
  ],
  unconfirmedCountries: [
    { code: "NE", source: "travtrack", reason: "ground-unconfirmed", observedDays: 1, pointCount: 12, firstDate: "2025-02-12", lastDate: "2025-02-12" }, // prettier-ignore
  ],
  excludedCountries: [],
  continents: [
    { continent: "Europe", visited: 1, total: 51 },
    { continent: "Asia", visited: 1, total: 49 },
  ],
  groups: [
    { key: "europe", continents: ["Europe"] },
    { key: "asia", continents: ["Asia"] },
  ],
  stamps: [{ iata: "LIS", country: "PT", date: "2023-08-01" }],
  insights: {
    daysAbroad: 8,
    daysAbroadThisYear: 1,
    newAirportsThisYear: 2,
    newContinentsThisYear: 0,
    transferAirports: 3,
    topAirport: { iata: "MUC", uses: 9 },
    countriesByYear: [
      { year: 2023, count: 1 },
      { year: 2024, count: 1 },
    ],
    milestones: [
      { kind: "firstOutsideEurope", n: null, date: "2024-04-01", countryCode: "JP", continent: "Asia", iata: null, evidence: "lodging", tripId: "trip-jp", tripName: "Japan", days: null, km: null }, // prettier-ignore
    ],
    next: [{ kind: "countryCount", target: 10, current: 2 }],
  },
};

const renderPage = () =>
  render(
    <MemoryRouter>
      <PassportPage />
    </MemoryRouter>
  );

describe("PassportPage — Weltbilanz (passport-weltbilanz)", () => {
  beforeEach(() => {
    getPassportMock.mockReset();
    getCountryDetailMock.mockReset();
    getCountryDetailMock.mockRejectedValue({ response: { status: 404 } });
    getPassportMock.mockResolvedValue(seeded);
  });

  it("shows the four KPIs from the seeded account, each with its year delta", async () => {
    renderPage();
    const countries = await screen.findByTestId("kpi-countries");
    expect(within(countries).getByText("2")).toBeInTheDocument();
    expect(within(countries).getByText("passport:kpi.of")).toBeInTheDocument();
    expect(within(countries).getByText("passport:kpi.deltaYear")).toBeInTheDocument();
    expect(within(screen.getByTestId("kpi-continents")).getByText("2")).toBeInTheDocument();
    expect(within(screen.getByTestId("kpi-airports")).getByText("12")).toBeInTheDocument();
    expect(
      within(screen.getByTestId("kpi-airports")).getByText("passport:kpi.transfers")
    ).toBeInTheDocument();
    expect(within(screen.getByTestId("kpi-daysAbroad")).getByText("8")).toBeInTheDocument();
  });

  it("colours the map by evidence and lists milestones instead of stamps", async () => {
    renderPage();
    const map = await screen.findByTestId("map-stub");
    expect(within(map).getByText("PT:visited")).toBeInTheDocument();
    expect(within(map).getByText("TD:transfer")).toBeInTheDocument();
    expect(within(map).getByText("NE:review")).toBeInTheDocument();
    const milestones = screen.getByTestId("passport-milestones");
    expect(
      within(milestones).getByText("passport:milestones.kind.firstOutsideEurope")
    ).toBeInTheDocument();
    expect(within(milestones).getByRole("link")).toHaveAttribute("href", "/trips/trip-jp");
    expect(screen.queryByText("passport:stamps")).toBeNull();
    expect(screen.queryByText("LIS")).toBeNull();
  });

  it("reloads the passport for the picked year", async () => {
    renderPage();
    await screen.findByTestId("kpi-countries");
    expect(getPassportMock).toHaveBeenLastCalledWith(undefined);
    fireEvent.click(screen.getByRole("button", { name: "common:yearPicker.previous" }));
    await vi.waitFor(() => expect(getPassportMock).toHaveBeenLastCalledWith(expect.any(Number)));
    expect(await screen.findByText("passport:view.subtitleYear")).toBeInTheDocument();
  });

  it("lists one card per country with its badge and opens the details", async () => {
    renderPage();
    fireEvent.click(await screen.findByRole("tab", { name: /passport:view\.tabs\.countries/ }));
    const cards = await screen.findByTestId("passport-country-cards");
    expect(within(cards).getByTestId("country-card-TD")).toHaveTextContent(
      "passport:badge.trackStay"
    );
    expect(within(cards).getByTestId("country-card-NE")).toHaveTextContent("passport:badge.review");
    fireEvent.click(within(cards).getByTestId("country-card-JP"));
    expect(await screen.findByTestId("passport-country-detail")).toHaveTextContent("Japan");
  });
});
