import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import ZoneCompletionSection from "../ZoneCompletionSection";
import { zoneCompletionApi, type ZoneCompletionCard } from "../../../lib/api/zoneCompletion";

/**
 * The one zone-completion card (spec 2026-12-11): counts, exception sections, samples, and a
 * confirmation that sends exactly the card's token. A refused confirmation is said on the card.
 */

vi.mock("../../../lib/api/zoneCompletion", () => ({
  zoneCompletionApi: { card: vi.fn(), dryRun: vi.fn(), confirm: vi.fn(), undo: vi.fn() },
}));
const api = vi.mocked(zoneCompletionApi);

const base = { status: "proposed", zoneSource: null, options: [], evidence: null };

const card: ZoneCompletionCard = {
  unseenChoices: 0,
  run: {
    id: "run-1",
    status: "dry_run",
    createdAt: "2026-12-12T08:00:00.000Z",
    tzdata: "2025b",
    resolver: "zoneOf/geo-tz@8.1.11",
    total: 2,
    done: 0,
    applied: 0,
    skipped: 0,
    error: null,
  },
  counts: {
    domains: {
      flights: { write: 1, report: 2, ask: 0 },
      lodging_stays: { write: 1, report: 0, ask: 1 },
    },
    exceptions: { legacy_fake_utc: 2, no_place: 1 },
  },
  confirmToken: "a".repeat(64),
  samples: [
    {
      ...base,
      id: "r-1",
      rowId: "s1",
      domain: "lodging_stays",
      part: "row",
      classification: "wall_clock",
      zone: "Europe/Berlin",
      candidates: [],
      sample: { before: "2027-03-10T15:00", after: "2027-03-10T15:00" },
      link: "/lodging/l1",
    },
  ],
  sections: {
    legacy_fake_utc: { count: 2, rows: [] },
    no_place: {
      count: 1,
      rows: [
        {
          ...base,
          id: "r-2",
          rowId: "s2",
          domain: "lodging_stays",
          part: "row",
          classification: "no_place",
          zone: null,
          candidates: [],
          sample: null,
          link: "/lodging/l2",
        },
      ],
    },
  },
};

const renderIt = (at = "/pending-updates") =>
  render(
    <MemoryRouter initialEntries={[at]}>
      <ZoneCompletionSection />
    </MemoryRouter>
  );

describe("ZoneCompletionSection", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.card.mockResolvedValue(card);
  });

  it("shows the counts, the exception sections and a before/after sample", async () => {
    renderIt();
    expect(await screen.findByTestId("zone-completion-counts")).toBeInTheDocument();
    expect(screen.getByTestId("zone-section-legacy_fake_utc")).toBeInTheDocument();
    expect(screen.getByTestId("zone-section-no_place")).toBeInTheDocument();
    expect(screen.getByTestId("zone-completion-samples")).toHaveTextContent(
      "10.03.2027 15:00 → 10.03.2027 15:00"
    );
  });

  it("confirms with exactly the card's token", async () => {
    api.confirm.mockResolvedValue(undefined);
    renderIt();
    await userEvent.click(
      await screen.findByRole("button", { name: /Übernehmen|Apply|actions\.confirm/ })
    );
    expect(api.confirm).toHaveBeenCalledWith("run-1", "a".repeat(64), {}, { includeUnseen: false });
  });

  it("says on the card when the server refuses a confirmation for a changed list", async () => {
    api.confirm.mockRejectedValue({ response: { status: 409 } });
    renderIt();
    await userEvent.click(
      await screen.findByRole("button", { name: /Übernehmen|Apply|actions\.confirm/ })
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /neu prüfen|check again|errors\.tokenMismatch/i
    );
  });

  it("renders nothing when there is no card", async () => {
    api.card.mockResolvedValue(null);
    const { container } = renderIt();
    await vi.waitFor(() => expect(api.card).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  describe("an applied run with nothing open (forgejo#470)", () => {
    const applied: ZoneCompletionCard = {
      ...card,
      confirmToken: null,
      run: { ...card.run, id: "run-applied", status: "applied", applied: 39, skipped: 0 },
      samples: [
        {
          ...card.samples[0],
          sample: { before: "2023-08-24T05:00", after: "2023-08-24T05:00" },
        },
      ],
    };

    beforeEach(() => {
      window.localStorage.clear();
      api.card.mockResolvedValue(applied);
    });

    it("is one line, with the examples and the sections behind Details", async () => {
      renderIt();
      const line = await screen.findByTestId("zone-completion-applied");
      expect(line).toHaveTextContent("zoneCompletion.applied.line");
      expect(screen.queryByTestId("zone-completion-samples")).toBeNull();
      expect(screen.queryByTestId("zone-section-no_place")).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: /applied\.details|Details/ }));
      expect(await screen.findByTestId("zone-completion-samples")).toBeInTheDocument();
    });

    it("no longer says 'werden übernommen' or 'fehlt die Zeitzone' once applied", async () => {
      const { container } = renderIt();
      await userEvent.click(
        await screen.findByRole("button", { name: /applied\.details|Details/ })
      );
      await screen.findByTestId("zone-completion-samples");
      // The test env renders keys: the applied header must use its own intro, not the open one.
      expect(container.textContent).toContain("zoneCompletion.applied.intro");
      expect(container.textContent).not.toMatch(/zoneCompletion\.intro(?!More)/);
      expect(screen.queryByTestId("zone-completion-counts")).toBeNull();
    });

    it("shows a stored wall-clock stamp in the account's date format, not as raw ISO", async () => {
      renderIt();
      await userEvent.click(
        await screen.findByRole("button", { name: /applied\.details|Details/ })
      );
      const samples = await screen.findByTestId("zone-completion-samples");
      expect(samples.textContent).not.toContain("2023-08-24T05:00");
      expect(samples.textContent).toMatch(/24\.08\.2023|08\/24\/2023|2023-08-24|24\. /);
      expect(samples.textContent).toContain("05:00");
    });

    it("undoes from the line", async () => {
      api.undo.mockResolvedValue(undefined);
      renderIt();
      await userEvent.click(
        await screen.findByRole("button", { name: /actions\.undo|Rückgängig|undo/i })
      );
      expect(api.undo).toHaveBeenCalledWith("run-applied");
    });

    it("closes the line, and the close is remembered for that run only", async () => {
      renderIt();
      await userEvent.click(await screen.findByRole("button", { name: /applied\.close|close/i }));
      expect(screen.queryByTestId("zone-completion-applied")).toBeNull();
      expect(window.localStorage.getItem("travstats.notice.zone-completion.run-applied")).toBe("1");
    });

    it("stays closed for the closed run and shows again for a new one", async () => {
      window.localStorage.setItem("travstats.notice.zone-completion.run-applied", "1");
      api.card.mockResolvedValue({ ...applied, run: { ...applied.run, id: "run-next" } });
      renderIt();
      expect(await screen.findByTestId("zone-completion-applied")).toBeInTheDocument();
    });

    it("shows a closed line again for the flight list's link to it, and closes from there", async () => {
      window.localStorage.setItem("travstats.notice.zone-completion.run-applied", "1");
      renderIt("/pending-updates#zone-completion");
      expect(await screen.findByTestId("zone-completion-applied")).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: /applied\.close|close/i }));
      expect(screen.queryByTestId("zone-completion-applied")).toBeNull();
    });

    it("keeps the full card when entries were skipped, so nothing is hidden", async () => {
      api.card.mockResolvedValue({ ...applied, run: { ...applied.run, skipped: 2 } });
      renderIt();
      expect(await screen.findByTestId("zone-completion-samples")).toBeInTheDocument();
      expect(screen.queryByTestId("zone-completion-applied")).toBeNull();
    });

    it("opens as the full card again when a new check finds something open", async () => {
      api.card.mockResolvedValue({ ...card, run: { ...card.run, id: "run-new" } });
      renderIt();
      expect(await screen.findByTestId("zone-completion-counts")).toBeInTheDocument();
      expect(screen.queryByTestId("zone-completion-applied")).toBeNull();
    });
  });
});
