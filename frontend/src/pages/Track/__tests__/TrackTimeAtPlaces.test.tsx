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
    const office = await screen.findByTestId("tap-office");
    expect(within(office).getByText("80")).toBeInTheDocument();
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
    const home = await screen.findByTestId("tap-home");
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
});
