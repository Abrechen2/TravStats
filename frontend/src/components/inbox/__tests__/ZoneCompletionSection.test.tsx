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

const renderIt = () =>
  render(
    <MemoryRouter>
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
      "2027-03-10T15:00 → 2027-03-10T15:00"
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
});
