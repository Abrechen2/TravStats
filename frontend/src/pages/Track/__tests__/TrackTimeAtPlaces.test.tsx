import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

vi.mock("../../../hooks/useTranslation", () => ({
  useTranslation: () => ({
    t: (k: string, o?: Record<string, unknown>) => (o ? `${k}${JSON.stringify(o)}` : k),
    i18n: { language: "de" },
  }),
}));
vi.mock("../../../hooks/useTodayZone", () => ({ useTodayZone: () => "Europe/Berlin" }));

import TrackTimeAtPlaces from "../TrackTimeAtPlaces";
import { timeAtPlacesApi, type TimeAtPlacesStats } from "../../../lib/api/timeAtPlaces";

/**
 * „Zeit an Orten" (spec 2026-11-29): every card names its coverage, a figure
 * the days cannot carry shows its reason — never 0 — and the days link to the
 * day view.
 */

const H = 3_600_000;
const cov = { measuredDays: 212, totalDays: 230 };
const none = { value: null, coverage: cov, days: [] };
const STATS: TimeAtPlacesStats = {
  year: 2026,
  from: "2026-01-01",
  until: "2026-11-29",
  ruleVersion: 1,
  freshness: {
    builtAt: null,
    pendingDays: 0,
    totalDays: 0,
    ruleVersion: 1,
    currentRuleVersion: 1,
    truncated: false,
  },
  coverage: cov,
  office: {
    value: {
      totalMs: 600 * H,
      days: 80,
      sessions: 150,
      typicalBlockMs: 4 * H,
      longestBlockMs: 6 * H,
      months: [{ month: "2026-06", days: 12, ms: 90 * H, sessions: 20, coverage: cov }],
    },
    reason: null,
    coverage: cov,
    days: ["2026-06-10"],
  },
  home: { ...none, reason: "privacyZone" },
  hotels: { ...none, reason: "noData", stays: [] },
  customers: { ...none, reason: "noPlace" },
  budget: { ...none, reason: "thinCoverage" },
  tripPrivate: { ...none, reason: "noData", trips: [] },
  habits: [],
  commute: { ...none, reason: "noPlace" },
  recovery: { gaps: [], medianGapDays: null },
  daily: [
    { day: "2026-06-09", homeMs: 20 * H, officeMs: null, measuredMs: 22 * H, reason: null },
    { day: "2026-06-10", homeMs: null, officeMs: null, measuredMs: null, reason: "noData" },
  ],
};

/** A fully measured account, to see that every section draws from its field. */
const FULL: TimeAtPlacesStats = {
  ...STATS,
  office: {
    ...STATS.office,
    value: {
      ...STATS.office.value!,
      months: [{ month: "2026-06", days: 12, ms: 90 * H, sessions: 20, coverage: cov }],
    },
  },
  home: {
    value: {
      totalMs: 300 * H,
      perMeasuredDayMs: 14 * H,
      months: [{ month: "2026-06", ms: 300 * H }],
    },
    reason: null,
    coverage: cov,
    days: [],
  },
  budget: {
    value: {
      totalMs: 10 * H,
      business: 6 * H,
      private: 2 * H,
      mixed: 1 * H,
      unknown: 1 * H,
      purposes: [{ key: "builtin:meeting", label: null, ms: 6 * H }],
    },
    reason: null,
    coverage: cov,
    days: [],
  },
  commute: {
    value: { commuteMs: 30 * H, officeMs: 240 * H, legs: 40, minutesPerOfficeHour: 7.5 },
    reason: null,
    coverage: cov,
    days: [],
  },
  customers: {
    value: {
      totalMs: 12 * H,
      customers: [
        { name: "Huber", ms: 4 * H, days: 2, sessions: 2 },
        { name: "Maier", ms: 8 * H, days: 3, sessions: 4 },
      ],
    },
    reason: null,
    coverage: cov,
    days: [],
  },
  hotels: {
    value: { stays: 2, nights: 3, nightsKnown: false, presenceMs: 30 * H },
    reason: null,
    coverage: cov,
    days: [],
    stays: [
      {
        stayId: "a",
        name: "Hotel A",
        fromDay: "2026-06-01",
        untilDay: "2026-06-04",
        value: { nights: 3, presenceMs: 40 * H },
        reason: null,
        coverage: cov,
        days: [],
      },
      {
        stayId: "b",
        name: "Hotel B",
        fromDay: "2026-07-01",
        untilDay: "2026-07-02",
        value: { nights: null, presenceMs: 10 * H },
        reason: null,
        coverage: cov,
        days: [],
      },
    ],
  },
  tripPrivate: {
    value: { privateMs: 5 * H, totalMs: 20 * H },
    reason: null,
    coverage: cov,
    days: [],
    trips: [
      {
        tripId: "t1",
        name: "Berlin",
        value: { privateMs: 5 * H, totalMs: 20 * H },
        reason: null,
        coverage: cov,
        days: [],
      },
    ],
  },
  habits: [
    {
      listId: "l1",
      name: "McDonald's",
      visits: 5,
      hoursMs: 3 * H,
      hoursReason: null,
      favourites: [
        { placeId: "p1", name: "Mitte", visits: 3, ms: 2 * H },
        { placeId: "p2", name: "Nord", visits: 2, ms: null },
      ],
      revisitDays: 7,
      coverage: cov,
      days: [],
    },
  ],
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(timeAtPlacesApi, "years").mockResolvedValue([{ year: 2026, count: 200 }]);
  vi.spyOn(timeAtPlacesApi, "stats").mockResolvedValue(STATS);
});
afterEach(cleanup);

const show = () =>
  render(
    <MemoryRouter>
      <TrackTimeAtPlaces />
    </MemoryRouter>
  );

describe("Zeit an Orten", () => {
  it("shows a measured figure with its coverage and its days", async () => {
    show();
    const office = await screen.findByTestId("tap-officeHome");
    expect(within(screen.getByTestId("tap-kpi-officeDays")).getByText("80")).toBeInTheDocument();
    expect(within(office).getByTestId("tap-coverage")).toHaveTextContent(
      '"measured":212,"total":230'
    );
    await userEvent.click(within(office).getByRole("button", { name: /track:timeAtPlaces.days/ }));
    expect(await within(office).findByRole("link", { name: "2026-06-10" })).toHaveAttribute(
      "href",
      "/track/2026-06-10"
    );
  });

  it("an abstaining figure shows its reason, never a 0", async () => {
    show();
    const home = await screen.findByTestId("tap-officeHome");
    expect(within(home).getByTestId("tap-abstain")).toHaveTextContent(
      "track:timeAtPlaces.reasons.privacyZone"
    );
    expect(within(home).queryByText("0")).toBeNull();
    expect(
      within(await screen.findByTestId("tap-budget")).getByTestId("tap-abstain")
    ).toHaveTextContent("track:timeAtPlaces.reasons.thinCoverage");
  });

  it("an unbuilt account shows a calm progress line and never a compute button", async () => {
    vi.spyOn(timeAtPlacesApi, "stats").mockResolvedValue({
      ...STATS,
      freshness: { ...STATS.freshness, pendingDays: 60, totalDays: 100, ruleVersion: null },
    });
    show();
    expect(await screen.findByRole("status")).toHaveTextContent('"percent":40');
    expect(screen.queryByRole("button", { name: /rebuild/i })).toBeNull();
    expect(screen.queryByText(/timeAtPlaces\.rebuild/)).toBeNull();
  });

  it("a failed load is shown, not an empty page", async () => {
    vi.spyOn(timeAtPlacesApi, "stats").mockRejectedValue(
      Object.assign(new Error("500"), { response: { status: 500, data: {} } })
    );
    show();
    expect(await screen.findByRole("alert")).toBeInTheDocument();
  });

  it("renders every section of the redesign from its field", async () => {
    vi.spyOn(timeAtPlacesApi, "stats").mockResolvedValue(FULL);
    show();
    for (const id of [
      "officeHome",
      "budget",
      "commute",
      "customers",
      "hotels",
      "tripPrivate",
      "habits",
      "heat",
    ]) {
      expect(await screen.findByTestId(`tap-${id}`)).toBeInTheDocument();
    }
    expect(screen.getByTestId("tap-kpis")).toBeInTheDocument();
    // Customers are ranked, the biggest first.
    const rows = screen.getAllByTestId("tap-customer-row");
    expect(rows[0]).toHaveTextContent("Maier");
    expect(screen.getAllByTestId("tap-hotel-band")).toHaveLength(2);
    expect(screen.getAllByTestId("tap-trip-row")).toHaveLength(1);
    expect(screen.getAllByTestId("tap-heat-cell")).toHaveLength(2);
    // A place without a duration is named by its visits only, not plotted.
    expect(screen.getAllByTestId("tap-habit-point")).toHaveLength(1);
    expect(screen.getByTestId("tap-habit-visits-only")).toHaveTextContent("Nord (2)");
    // Hotel nights are unknown for one stay, so the KPI is empty, not a partial sum.
    expect(screen.getByTestId("tap-kpi-nights-value")).toHaveTextContent("—");
    expect(screen.getByTestId("tap-kpi-commute-value")).toHaveTextContent("7,5");
  });

  it("an absent value is empty with a reason in the KPIs and the calendar, never 0", async () => {
    show();
    const home = await screen.findByTestId("tap-kpi-home");
    expect(within(home).getByTestId("tap-kpi-home-value")).toHaveTextContent("—");
    expect(home).toHaveTextContent("track:timeAtPlaces.short.privacyZone");
    expect(screen.getByTestId("tap-kpi-commute-value")).toHaveTextContent("—");
    const cells = screen.getAllByTestId("tap-heat-cell");
    const unmeasured = cells.find((c) => c.getAttribute("data-day") === "2026-06-10")!;
    expect(unmeasured.getAttribute("data-empty")).toBe("1");
    expect(unmeasured.querySelector("title")).toHaveTextContent("heat.notMeasured");
    expect(screen.getByTestId("tap-heat")).not.toHaveTextContent(/\b0 h\b/);
  });
});
