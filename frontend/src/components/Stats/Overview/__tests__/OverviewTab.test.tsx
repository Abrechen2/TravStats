import type { DomainKey } from "../../../../shared/domains";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render as rtlRender, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { MemoryRouter } from "react-router-dom";
import type { DomainStatsMap } from "../../../../lib/stats/domain-stats";
import type { StatsPeriod } from "../../useStatsPeriod";
import type { SectionVisibility } from "../../../../hooks/useSectionVisibility";

// Use the real settingsStore (not the global selector-only mock from
// setup.ts) so useEnabledDomains() returns real state we control below.
vi.unmock("../../../../store/settingsStore");

// The overview tab loads the travel account and the domain records on mount.
vi.mock("@/lib/api/stats", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/stats")>();
  return {
    ...actual,
    statsApi: {
      ...actual.statsApi,
      getTravelAccount: vi.fn().mockResolvedValue(null),
      getCo2: vi.fn().mockResolvedValue(null),
      getDomainRecords: vi.fn().mockResolvedValue([]),
      getRecordsPayload: vi.fn().mockResolvedValue({ records: [], furthestPoints: null }),
      getCrossDomainStats: vi.fn().mockResolvedValue({ unavailable: [] }),
      getYearStats: vi.fn().mockResolvedValue({
        totals: { loggedKm: null, recordedKm: null, recordedPoints: null },
        years: [],
      }),
      getPassport: vi.fn().mockResolvedValue({ countries: [] }),
    },
  };
});

// "Mit wem unterwegs" fetches on its own (its suite is CompanionsTogetherSection.test).
vi.mock("../../../purpose/PurposeHiddenHint", () => ({ default: () => null }));
vi.mock("../CompanionsTogetherSection", () => ({ default: () => null }));

// The tour figures fetch on their own; here only WHERE they are drawn matters.
vi.mock("../../roadtrip/TourStatsSection", () => ({
  default: () => <div data-testid="tour-stats" />,
}));

import OverviewTab from "../OverviewTab";
import { useSettingsStore } from "../../../../store/settingsStore";
import { statsApi } from "../../../../lib/api/stats";
import { hiding } from "../../__tests__/sectionVisibilityStub";

// The card's "Details" is a router link now (B04), so it needs a router.
const render = (ui: ReactElement): ReturnType<typeof rtlRender> =>
  rtlRender(ui, { wrapper: MemoryRouter });

function flightStats(yearlyEvents: Record<number, number>): DomainStatsMap {
  const yearlyActiveDays = { ...yearlyEvents };
  // One day per year carries that year's whole tally — enough for the
  // comparison window to have something to cut, and it sums to yearlyEvents.
  const dailyEvents = Object.fromEntries(
    Object.entries(yearlyEvents).map(([year, count]) => [`${year}-06-15`, count])
  );
  return {
    flight: {
      domain: "flight",
      hasData: true,
      summaryByYear: {},
      totalEvents: Object.values(yearlyEvents).reduce((a, b) => a + b, 0),
      countries: ["DE"],
      yearlyEvents,
      dailyEvents,
      yearlyActiveDays,
      monthlyActiveDays: {},
      dailyActiveDays: {},
      weekdayEvents: {},
      summary: {
        headlineKpis: [],
        detailRoute: "/stats?tab=flight",
      },
    },
  };
}

// The period belongs to the page now; its behaviour is pinned in
// `Stats/__tests__/StatsPeriod.test.tsx`. Here it is only an input.
const period: StatsPeriod = {
  selectedYear: 2024,
  compareYear: null,
  compareEnabled: false,
  setSelectedYear: () => {},
  setCompareYear: () => {},
  setCompareEnabled: () => {},
  scope: { year: 2024, compareYear: null },
};

function renderOverview(visibility: SectionVisibility = hiding()): void {
  render(
    <OverviewTab
      stats={flightStats({ 2024: 6 })}
      loading={false}
      period={period}
      visibility={visibility}
      achievements={null}
    />
  );
}

// 2026-09-05, promote check with the beta flag off: the tab strip had learned
// to hide POI, the overview's chips and cards had not. Later the same day the
// domain left the switch altogether; what remains of the rule is the user's
// own domain choice, asked through the same `usePlacesAccess`.
describe("OverviewTab — the POI domain follows the user's domain choice", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("draws no POI chip or card when the user has the domain off", () => {
    useSettingsStore.setState({ enabledDomains: ["flight"], betaFeaturesEnabled: true });
    renderOverview();
    expect(screen.queryAllByText("common:domain.poi")).toHaveLength(0);
    expect(screen.queryAllByText("common:domain.flight").length).toBeGreaterThan(0);
  });

  it.each([
    ["off", false],
    ["on", true],
  ])("draws them with the domain on, whatever the beta flag (%s) says", (_label, flag) => {
    useSettingsStore.setState({ enabledDomains: ["flight", "poi"], betaFeaturesEnabled: flag });
    renderOverview();
    expect(screen.queryAllByText("common:domain.poi").length).toBeGreaterThan(0);
  });
});

describe("OverviewTab — cross-domain points without a flight tab", () => {
  beforeEach(() => {
    vi.mocked(statsApi.getRecordsPayload).mockClear();
    useSettingsStore.setState({ enabledDomains: ["cruise"], betaFeaturesEnabled: true });
  });

  it("offers both points without surfacing legacy flight records or their help", async () => {
    vi.mocked(statsApi.getRecordsPayload).mockResolvedValueOnce({
      records: [
        { id: "longest-flight", value: 500, unit: "km" },
        { id: "northernmost", value: 60, unit: "degrees-north", airportIata: "OSL" },
      ],
      furthestPoints: {
        northernmost: { kind: "port", lat: 42, lon: 12, name: "North Port" },
        southernmost: { kind: "port", lat: 36, lon: 15, name: "South Port" },
      },
    });
    renderOverview();
    expect(await screen.findByText("North Port")).toBeInTheDocument();
    expect(screen.getByText("South Port")).toBeInTheDocument();
    expect(screen.queryByText("OSL")).not.toBeInTheDocument();
    expect(screen.queryByText("stats:records.names.longest-flight")).not.toBeInTheDocument();
  });

  it("does not fetch points when the overview block is hidden", () => {
    renderOverview(hiding("domainRecords"));
    expect(statsApi.getRecordsPayload).not.toHaveBeenCalled();
  });

  it("leaves points on the flight tab when available", () => {
    useSettingsStore.setState({ enabledDomains: ["flight", "cruise"] });
    renderOverview();
    expect(statsApi.getRecordsPayload).not.toHaveBeenCalled();
  });
});

describe("OverviewTab hides the blocks the reader switched off", () => {
  beforeEach(() => {
    localStorage.clear();
    useSettingsStore.setState({ enabledDomains: ["flight"] });
  });

  it("drops the key figures and keeps the per-domain cards", () => {
    renderOverview(hiding("kpis"));
    expect(screen.queryByText("stats:overview.kpisLabel")).not.toBeInTheDocument();
    expect(screen.getByText("stats:overview.perDomainLabel")).toBeInTheDocument();
  });
});

// Tours are a domain of their own (tours-own-domain T3): their insights live on the tour tab, and
// the overview carries them as one card among the domains — never as a block of its own, with the
// roadtrip tab there or not.
describe("OverviewTab does not carry the tour insights", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it.each<[DomainKey[], string]>([
    [["flight", "tour"], "roadtrips switched off, tours shown"],
    [["flight", "roadtrip", "tour"], "roadtrips and tours shown"],
    [["flight"], "tour domain off"],
  ])("draws no tour block with %j (%s)", (enabledDomains) => {
    useSettingsStore.setState({ enabledDomains, betaFeaturesEnabled: true });
    renderOverview();
    expect(screen.queryByTestId("tour-stats")).not.toBeInTheDocument();
  });
});

/**
 * forgejo#299: the "Länder besucht" tile counts the passport's VISITED
 * countries, not the countries a domain's records touched. The flight adapter
 * here touched only DE; the passport proves visits to JP and KR by flight in
 * 2024 and lists DE as ground presence only.
 */
describe("OverviewTab — the countries tile uses the passport's visited rule", () => {
  /** The big figure drawn right above the tile's label. */
  const countriesValue = (): string | null | undefined =>
    screen.getAllByText("stats:overviewKpis.countries").find((el) => el.tagName === "H3")
      ?.previousElementSibling?.textContent;

  beforeEach(() => {
    localStorage.clear();
    useSettingsStore.setState({ enabledDomains: ["flight"], betaFeaturesEnabled: true });
  });

  it("shows the visited count from the passport index", async () => {
    vi.mocked(statsApi.getPassport).mockResolvedValue({
      countries: [
        { code: "DE", visitSources: [] },
        { code: "JP", visitSources: [{ domain: "flight", years: [2024], undated: false }] },
        { code: "KR", visitSources: [{ domain: "flight", years: [2024], undated: false }] },
      ],
    } as unknown as Awaited<ReturnType<typeof statsApi.getPassport>>);
    renderOverview(hiding());

    // Touched by the flight adapter: 1 (DE). Visited by the passport: 2.
    await waitFor(() => expect(countriesValue()).toBe("2"));
  });

  it("shows a dash, not the touched countries, when the passport cannot be loaded", async () => {
    vi.mocked(statsApi.getPassport).mockRejectedValue(new Error("boom"));
    renderOverview(hiding());

    await waitFor(() => expect(countriesValue()).toBe("—"));
  });
});
