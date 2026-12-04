import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { germanUseTranslation } from "../../../../__tests__/helpers/germanT";
import InboxWorkspace from "../InboxWorkspace";
import { dataQualityFlagsApi } from "../../../../lib/api/dataQualityFlags";
import { tripSuggestionsApi } from "../../../../lib/api/tripSuggestions";
import { pendingUpdatesApi } from "../../../../lib/api/pendingUpdates";
import { photoJourneysApi } from "../../../../lib/api/photoJourneys";
import { tripsApi } from "../../../../lib/api/trips";
import { flag, photo, suggestion, trip, update } from "./fixtures";
import { answerInBulk } from "../../../../lib/api/inboxBulk";

vi.mock("../../../../lib/api/dawarichStays", () => ({
  dawarichStaysApi: {
    list: vi.fn(async () => []),
    listPage: vi.fn(async () => ({ rows: [], truncated: false })),
    choices: vi.fn(),
  },
}));
vi.mock("../../../../lib/api/inboxBulk", () => ({ answerInBulk: vi.fn() }));
vi.mock("../../../../hooks/useTranslation", () => ({
  useTranslation: () => germanUseTranslation(),
}));
vi.mock("../../../../lib/api/dataQualityFlags", () => ({
  dataQualityFlagsApi: { getAll: vi.fn(), run: vi.fn(), dismiss: vi.fn(), resolve: vi.fn() },
}));
vi.mock("../../../../lib/api/tripSuggestions", () => ({
  tripSuggestionsApi: { list: vi.fn(), accept: vi.fn(), dismiss: vi.fn(), undoDismissals: vi.fn() },
}));
vi.mock("../../../../lib/api/pendingUpdates", () => ({
  pendingUpdatesApi: { getAll: vi.fn(), apply: vi.fn(), update: vi.fn(), reject: vi.fn() },
}));
vi.mock("../../../../lib/api/photoJourneys", () => ({
  photoJourneysApi: { list: vi.fn(), accept: vi.fn(), dismiss: vi.fn(), review: vi.fn() },
  photoJourneyPreviewUrl: () => "",
}));
vi.mock("../../../GlobeLoader", () => ({ GlobeLoader: () => null }));
vi.mock("../../../../lib/api/trips", () => ({
  tripsApi: { getAll: vi.fn(), getById: vi.fn(), update: vi.fn(), create: vi.fn() },
}));

/**
 * Bulk answers in the inbox (owner 2026-11-26): grouped by trip, narrowed by a period, and
 * "Alle annehmen" that leaves what needs input and reports a partial failure item by item.
 * Owner 2026-12-05: the inbox said "3 von 32" and the bulk buttons reached only the three shown;
 * "Alle anzeigen" loads the whole set, and "annehmen" is offered only where it can work.
 */
function mount(url = "/pending-updates") {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <InboxWorkspace photosVisible />
    </MemoryRouter>
  );
}
const flag2 = { ...flag, id: "flag2" };
const PROPOSAL = "Reise mit diesen Angaben anlegen";

describe("Inbox bulk answers", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(dataQualityFlagsApi.getAll).mockResolvedValue({ flags: [flag, flag2], count: 2 });
    vi.mocked(tripSuggestionsApi.list).mockResolvedValue({
      suggestions: [suggestion],
      total: 1,
      home: "history",
      truncated: false,
    });
    vi.mocked(pendingUpdatesApi.getAll).mockResolvedValue({ updates: [], count: 0 });
    vi.mocked(photoJourneysApi.list).mockResolvedValue([photo]);
    vi.mocked(tripsApi.getAll).mockResolvedValue([trip]);
  });

  it("groups by trip: a trip's group rejects its own items in bulk, and offers no accept that would only be skipped", async () => {
    mount("/pending-updates?view=journey");
    const group = await screen.findByTestId("inbox-bulk-group-trip:trip1");
    expect(within(group).queryByRole("button", { name: /Alle annehmen/ })).toBeNull();
    expect(group).toHaveTextContent("Sammel-Annehmen nur für Flug-Updates und GPS-Aufenthalte.");
    vi.mocked(answerInBulk).mockResolvedValue([
      { kind: "review", id: "flag1", outcome: "done", undoable: true },
      { kind: "review", id: "flag2", outcome: "done", undoable: true },
    ]);
    await userEvent.click(within(group).getByRole("button", { name: "Alle ablehnen (2)" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("2 Vorschläge:");
    await userEvent.click(within(dialog).getByRole("button", { name: "Alle ablehnen" }));
    await waitFor(() =>
      expect(answerInBulk).toHaveBeenCalledWith("reject", [
        { kind: "review", id: "flag1" },
        { kind: "review", id: "flag2" },
      ])
    );
  });

  it("the period filter keeps only the items whose travel day lies in it, in the URL", async () => {
    mount("/pending-updates?from=2026-09-01&to=2026-09-30");
    await screen.findAllByRole("button", { name: "Reisezeitraum speichern und prüfen" });
    expect(screen.queryByRole("button", { name: PROPOSAL })).toBeNull();
    // The period is a DateRangeField: the day reads in the profile format (DD.MM.YYYY).
    expect(screen.getByLabelText("Von")).toHaveValue("01.09.2026");
  });

  it("'Alle annehmen' sends only the kinds that accept as they stand, says what stays, and names a failed item", async () => {
    vi.mocked(pendingUpdatesApi.getAll).mockImplementation(async (filter) => ({
      updates: filter?.status === "pending" ? [update] : [],
      count: filter?.status === "pending" ? 1 : 0,
    }));
    vi.mocked(answerInBulk).mockResolvedValue([
      { kind: "updates", id: update.id, outcome: "failed", reason: "NOT_FOUND" },
    ]);
    mount();
    const bar = await screen.findByTestId("inbox-bulk-all");
    await waitFor(() =>
      expect(within(bar).getByRole("button", { name: "Alle annehmen (1)" })).toBeInTheDocument()
    );
    expect(bar).toHaveTextContent("Gilt für die 5 gefilterten Einträge");
    await userEvent.click(within(bar).getByRole("button", { name: "Alle annehmen (1)" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("1 Vorschläge: 1 Flug-Updates");
    expect(dialog).toHaveTextContent("4 weitere bleiben offen.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Alle annehmen" }));
    const alert = await within(bar).findByRole("alert");
    expect(alert).toHaveTextContent("0 erledigt · 0 braucht Eingabe · 1 fehlgeschlagen");
    expect(alert).toHaveTextContent("nicht mehr vorhanden");
    // Only inbox kinds that accept as they stand go out — never a plugin archive proposal.
    expect(answerInBulk).toHaveBeenCalledWith("accept", [{ kind: "updates", id: update.id }]);
  });

  it("says so when the bulk request fails as a whole", async () => {
    vi.mocked(answerInBulk).mockRejectedValue(new Error("offline"));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mount();
    const bar = await screen.findByTestId("inbox-bulk-all");
    await waitFor(() => within(bar).getByRole("button", { name: "Alle ablehnen (4)" }));
    await userEvent.click(within(bar).getByRole("button", { name: "Alle ablehnen (4)" }));
    await userEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Alle ablehnen" })
    );
    expect(await within(bar).findByRole("alert")).toHaveTextContent(
      "Die Sammelantwort hat nicht geklappt."
    );
  });

  it("'Alle anzeigen' loads every trip suggestion, and 'Alle ablehnen' acts on the whole set with the exact count and can be undone", async () => {
    const proposal = (n: number) => ({ ...suggestion, id: `s${n}`, startDay: `2026-0${n}-01` });
    vi.mocked(tripSuggestionsApi.list).mockImplementation(async (options) =>
      options?.all
        ? {
            suggestions: [1, 2, 3, 4, 5].map(proposal),
            total: 4,
            older: 1,
            home: "history",
            truncated: false,
          }
        : {
            suggestions: [1, 2, 3].map(proposal),
            total: 4,
            older: 1,
            home: "history",
            truncated: false,
          }
    );
    mount("/pending-updates?tab=trips");
    const bar = await screen.findByTestId("inbox-bulk-all");
    // Only three of five loaded: the bar says so instead of acting on them silently.
    await waitFor(() => expect(bar).toHaveTextContent("nur 3 von 5 geladen"));
    expect(screen.getByText("3 von 4 Reise-Vorschlägen offen.")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Alle anzeigen (5)" }));
    await waitFor(() => expect(tripSuggestionsApi.list).toHaveBeenLastCalledWith({ all: true }));
    await waitFor(() =>
      expect(within(bar).getByRole("button", { name: "Alle ablehnen (5)" })).toBeInTheDocument()
    );
    expect(bar).not.toHaveTextContent("geladen.");
    // Trip suggestions need a name and a selection: no bulk accept for them.
    expect(within(bar).queryByRole("button", { name: /Alle annehmen/ })).toBeNull();

    vi.mocked(answerInBulk).mockImplementation(async (_action, items) =>
      items.map((i) => ({ ...i, outcome: "done" as const, undoable: true as const }))
    );
    await userEvent.click(within(bar).getByRole("button", { name: "Alle ablehnen (5)" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("5 Vorschläge: 5 Reisevorschläge");
    expect(dialog).toHaveTextContent("Alle 5 werden abgelehnt");
    await userEvent.click(within(dialog).getByRole("button", { name: "Alle ablehnen" }));
    await waitFor(() =>
      expect(answerInBulk).toHaveBeenCalledWith(
        "reject",
        ["s1", "s2", "s3", "s4", "s5"].map((id) => ({ kind: "trips", id }))
      )
    );
    vi.mocked(tripSuggestionsApi.undoDismissals).mockResolvedValue(5);
    await userEvent.click(await within(bar).findByRole("button", { name: "Rückgängig (5)" }));
    await waitFor(() =>
      expect(tripSuggestionsApi.undoDismissals).toHaveBeenCalledWith(["s1", "s2", "s3", "s4", "s5"])
    );
  });

  it("a bulk rejection that empties the inbox keeps its result and its undo", async () => {
    vi.mocked(tripSuggestionsApi.list).mockResolvedValue({
      suggestions: [],
      total: 0,
      home: "history",
      truncated: false,
    });
    vi.mocked(photoJourneysApi.list).mockResolvedValue([]);
    vi.mocked(answerInBulk).mockImplementation(async (_action, items) =>
      items.map((i) => ({ ...i, outcome: "done" as const, undoable: true as const }))
    );
    mount();
    const bar = await screen.findByTestId("inbox-bulk-all");
    await userEvent.click(await within(bar).findByRole("button", { name: "Alle ablehnen (2)" }));
    vi.mocked(dataQualityFlagsApi.getAll).mockResolvedValue({ flags: [], count: 0 });
    await userEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Alle ablehnen" })
    );
    await waitFor(() => expect(dataQualityFlagsApi.getAll).toHaveBeenCalledTimes(2));
    expect(
      await within(screen.getByTestId("inbox-bulk-all")).findByRole("button", {
        name: "Rückgängig (2)",
      })
    ).toBeInTheDocument();
  });

  it("a request that fails after its first 200 items keeps what was answered and reloads", async () => {
    const many = Array.from({ length: 201 }, (_, i) => ({ ...update, id: `u${i}` }));
    vi.mocked(pendingUpdatesApi.getAll).mockImplementation(async (filter) => ({
      updates: filter?.status === "pending" ? many : [],
      count: filter?.status === "pending" ? many.length : 0,
    }));
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(answerInBulk)
      .mockImplementationOnce(async (_action, items) =>
        items.map((i) => ({ ...i, outcome: "done" as const }))
      )
      .mockRejectedValueOnce(new Error("offline"));
    mount("/pending-updates?tab=updates");
    const bar = await screen.findByTestId("inbox-bulk-all");
    await userEvent.click(await within(bar).findByRole("button", { name: "Alle annehmen (201)" }));
    await userEvent.click(
      within(await screen.findByRole("dialog")).getByRole("button", { name: "Alle annehmen" })
    );
    expect(await within(bar).findByRole("alert")).toHaveTextContent(
      "200 erledigt · 0 braucht Eingabe · 1 fehlgeschlagen"
    );
    expect(answerInBulk).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(pendingUpdatesApi.getAll).toHaveBeenCalledTimes(4));
  });
});
