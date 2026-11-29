import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import AchievementLeaderboard from "../AchievementLeaderboard";
import { comparisonApi } from "../../../lib/api/comparison";
import { buildFederatedBoard, STALE_AFTER_MS } from "../../../lib/comparison/achievementBoard";
import type { LeaderboardRow } from "../../../lib/comparison/types";

vi.mock("../../../hooks/useTranslation", () => ({
  useTranslation: () => ({
    t: (k: string, o?: Record<string, unknown>) => (o?.age ? `${k}:${o.age}` : k),
    i18n: { language: "de", exists: () => false },
  }),
}));
vi.mock("../../ui/PageHeader", () => ({ default: () => null }));
vi.mock("../../../lib/api/comparison", async (original) => ({
  ...(await original<typeof import("../../../lib/api/comparison")>()),
  comparisonApi: { leaderboard: vi.fn() },
}));

const NOW = new Date("2026-11-29T12:00:00.000Z");
const snapshot = (metrics: Record<string, number | null>, asOf = NOW.toISOString()) => ({
  schema: "travstats-leaderboard" as const,
  version: 2 as const,
  asOf,
  year: null,
  domains: ["flight"],
  metrics,
  partial: [],
});
const row = (
  key: string,
  name: string,
  origin: string | null,
  metrics: Record<string, number | null> | null,
  over: Partial<LeaderboardRow> = {}
): LeaderboardRow => ({
  person: {
    key,
    kind: key === "self" ? "self" : origin ? "remote" : "local",
    username: name.toLowerCase(),
    displayName: name,
    origin,
  },
  status: "ok",
  snapshot: metrics ? snapshot(metrics) : null,
  sharedYear: null,
  ...over,
});
const totals = (unlocked: number, points: number) => ({
  achievementsUnlocked: unlocked,
  achievementPoints: points,
});

const rows: LeaderboardRow[] = [
  row("self", "Dennis", null, totals(40, 900)),
  row("remote:r1", "Vater", "https://trav.abrechen2.org", totals(55, 1200)),
  row("local:l1", "Ben", null, totals(10, 100)),
  row("local:l2", "Hidden", null, { flights: 3 }),
  row("remote:r2", "NoConsent", "https://other.example", null, { status: "notShared" }),
  row("remote:r3", "Down", "https://down.example", null, { status: "unreachable" }),
];

beforeEach(() => {
  vi.mocked(comparisonApi.leaderboard).mockReset();
  // The fixtures' ages are measured from NOW. Only `Date` is faked, so the clock the
  // rendered board reads stands at NOW while testing-library's waits keep real timers;
  // without this the test turned red once the wall clock passed NOW + the stale limit.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("connected-servers board", () => {
  it("lists a remote person with consent, with the server host and a link to the friends comparison", () => {
    const board = buildFederatedBoard(rows, NOW);
    expect(board.entries.map((e) => [e.rank, e.name, e.host])).toEqual([
      [1, "Vater", "trav.abrechen2.org"],
      [2, "Dennis", null],
      [3, "Ben", null],
    ]);
  });

  it("leaves out, and only counts, people whose snapshot has no achievement totals", () => {
    const board = buildFederatedBoard(rows, NOW);
    expect(board.entries.map((e) => e.name)).not.toContain("NoConsent");
    expect(board.entries.map((e) => e.name)).not.toContain("Hidden");
    expect(board.notSharing).toBe(2);
    expect(board.unreachable).toBe(1);
  });

  it("shows the age of a stale snapshot and none for a fresh one", () => {
    const old = new Date(NOW.getTime() - STALE_AFTER_MS - 1000).toISOString();
    const stale = row("remote:r1", "Vater", "https://trav.abrechen2.org", totals(5, 50));
    stale.snapshot = snapshot(totals(5, 50), old);
    const fresh = row("remote:r4", "Fresh", "https://f.example", totals(5, 50));
    const board = buildFederatedBoard([stale, fresh], NOW);
    expect(board.entries.find((e) => e.name === "Vater")?.staleSince).toBe(old);
    expect(board.entries.find((e) => e.name === "Fresh")?.staleSince).toBeNull();
  });

  it("flags a person whose badge catalogue differs from the reader's", () => {
    const withCat = (r: LeaderboardRow, catalogue: string): LeaderboardRow => ({
      ...r,
      achievements: { catalogue, items: [] },
    });
    const board = buildFederatedBoard(
      [
        withCat(rows[0], "a".repeat(16)),
        withCat(rows[1], "b".repeat(16)),
        withCat(rows[2], "a".repeat(16)),
      ],
      NOW
    );
    expect(board.entries.map((e) => [e.name, e.otherCatalogue])).toEqual([
      ["Vater", true],
      ["Dennis", false],
      ["Ben", false],
    ]);
  });

  it("renders the tab, the hint without names, the age, and a name link that opens the friend's comparison", async () => {
    const old = new Date(NOW.getTime() - 5 * 3_600_000).toISOString();
    const withAge = rows.map((r) =>
      r.person.key === "remote:r1" && r.snapshot
        ? { ...r, snapshot: { ...r.snapshot, asOf: old } }
        : r
    );
    vi.mocked(comparisonApi.leaderboard).mockResolvedValue({ year: null, rows: withAge });
    render(
      <MemoryRouter>
        <AchievementLeaderboard entries={[]} onBack={() => undefined} />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole("radio", { name: "achievements:leaderboard.tabConnected" }));
    const link = await screen.findByRole("link", { name: /Vater · trav\.abrechen2\.org/ });
    expect(link.getAttribute("href")).toBe("/freunde?person=remote%3Ar1");
    expect(screen.getByTestId("federated-age").textContent).toContain(
      "achievements:leaderboard.asOf"
    );
    const hint = screen.getByTestId("federated-hint");
    expect(hint.textContent).toBe("achievements:leaderboard.notSharing");
    expect(screen.queryByText(/NoConsent/)).toBeNull();
    expect(screen.queryByText(/Hidden/)).toBeNull();
    // The reader's own row is not a link: there is no comparison with oneself.
    expect(screen.queryByRole("link", { name: /Dennis/ })).toBeNull();
    await waitFor(() => expect(comparisonApi.leaderboard).toHaveBeenCalledTimes(1));
  });

  it("names the failure instead of showing an empty board", async () => {
    vi.mocked(comparisonApi.leaderboard).mockRejectedValue(new Error("down"));
    render(
      <MemoryRouter>
        <AchievementLeaderboard entries={[]} onBack={() => undefined} />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByRole("radio", { name: "achievements:leaderboard.tabConnected" }));
    expect(await screen.findByTestId("federated-failed")).toBeTruthy();
  });
});
