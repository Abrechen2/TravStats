import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";

import ZoneCompletionSection from "../ZoneCompletionSection";
import {
  zoneCompletionApi,
  type LegacyEvidence,
  type ZoneCardRow,
  type ZoneCompletionCard,
} from "../../../lib/api/zoneCompletion";

/**
 * Per-entry choice on the zone-completion card (owner, 2026-12-12): conflicts, DST gaps and the
 * "Altmarke-Flüge" are shown one by one with their answers. Only a legacy flight starts on its
 * default reading (owner, 2026-12-13); every pick, "leave as is" included, travels with the
 * confirmation; a refusal is said on the card.
 */

vi.mock("../../../lib/api/zoneCompletion", () => ({
  zoneCompletionApi: { card: vi.fn(), dryRun: vi.fn(), confirm: vi.fn(), undo: vi.fn() },
}));
const api = vi.mocked(zoneCompletionApi);

const evidence: LegacyEvidence = {
  route: {
    flightNumber: "XX100",
    dep: { iata: "FRA", name: "Frankfurt" },
    arr: { iata: "JFK", name: "New York" },
  },
  defaultKey: "reading:wall",
  basis: "flightTime",
  unverified: true,
  zones: { dep: "Europe/Berlin", arr: "America/New_York" },
  stored: { dep: "2026-04-10T10:00", arr: "2026-04-10T12:45" },
  km: 6206,
  typicalHours: { min: 6.2, max: 26.3 },
  wall: { dep: "2026-04-10T10:00", arr: "2026-04-10T12:45", hours: 8.75, plausible: true },
  wallGap: false,
  wallAmbiguous: false,
  utc: { dep: "2026-04-10T12:00", arr: "2026-04-10T08:45", hours: 2.75, plausible: false },
  documents: [{ id: "d1", name: "Buchung-Muster.pdf", url: "/api/v1/documents/d1/file" }],
};

const row = (over: Partial<ZoneCardRow>): ZoneCardRow => ({
  id: "x",
  rowId: "x",
  status: "proposed",
  zoneSource: null,
  options: [],
  evidence: null,
  domain: "flights",
  part: "row",
  classification: "real_instant",
  zone: null,
  candidates: [],
  sample: null,
  link: null,
  ...over,
});

const legacy = row({
  id: "r-legacy",
  rowId: "f1",
  part: "semantics",
  classification: "legacy_fake_utc",
  zone: "Europe/Berlin",
  sample: { before: "2026-04-10T10:00", after: null },
  link: "/flights/f1",
  evidence: evidence as unknown as Record<string, unknown>,
  options: [
    { key: "reading:wall", zone: "Europe/Berlin", gap: null, reading: "wall", sample: null },
    { key: "reading:utc", zone: "Europe/Berlin", gap: null, reading: "utc", sample: null },
  ],
});
const conflict = row({
  id: "r-border",
  rowId: "c1",
  domain: "cruise_stops",
  sample: { before: "2027-07-01T08:00", after: null },
  options: [
    { key: "zone:Asia/Tokyo", zone: "Asia/Tokyo", gap: null, reading: null, sample: null },
    { key: "zone:Europe/Berlin", zone: "Europe/Berlin", gap: null, reading: null, sample: null },
  ],
});
const gap = row({
  id: "r-gap",
  rowId: "s1",
  domain: "lodging_stays",
  options: ["earlier", "later"].map((g, i) => ({
    key: `zone:Europe/Berlin|gap:${g}`,
    zone: "Europe/Berlin",
    gap: g as "earlier" | "later",
    reading: null,
    sample: {
      before: "2027-03-28T02:30",
      after: i === 0 ? "2027-03-28T01:30" : "2027-03-28T03:30",
    },
  })),
});

const cardOf = (status = "dry_run"): ZoneCompletionCard => ({
  unseenChoices: 0,
  run: {
    id: "run-1",
    status,
    createdAt: "2026-12-12T08:00:00.000Z",
    tzdata: "2025b",
    resolver: "zoneOf/geo-tz@8.1.11",
    total: 0,
    done: 0,
    applied: 0,
    skipped: 0,
    error: null,
  },
  counts: { domains: { flights: { write: 0, report: 0, ask: 3 } }, exceptions: {} },
  confirmToken: status === "dry_run" ? "b".repeat(64) : null,
  samples: [],
  sections: {
    legacy_fake_utc: { count: 1, rows: [legacy] },
    border_conflict: { count: 1, rows: [conflict] },
    dst_gap: { count: 1, rows: [gap] },
  },
});

const renderIt = () =>
  render(
    <MemoryRouter>
      <ZoneCompletionSection />
    </MemoryRouter>
  );
const confirmButton = () => screen.queryByRole("button", { name: /Übernehmen|Apply|confirm/ });

describe("ZoneCompletionSection — per-entry choice", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.card.mockResolvedValue(cardOf());
  });

  it("shows every entry one by one with its answers; only the flight starts on its default", async () => {
    renderIt();
    const border = await screen.findByTestId("zone-choice-c1-row");
    expect(within(border).getAllByRole("radio")).toHaveLength(3);
    const all = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(all.filter((r) => r.checked).map((r) => r.value)).toEqual(["reading:wall"]);
    expect(within(screen.getByTestId("zone-choice-s1-row")).getAllByRole("radio")).toHaveLength(3);
    // Nothing to write and nothing picked: no confirmation offered.
    expect(confirmButton()).toBeNull();
  });

  it.each(["reversed", "gap"])("explains an unavailable local reading as %s", async (basis) => {
    const card = cardOf();
    card.sections.legacy_fake_utc.rows = [
      {
        ...legacy,
        options: [legacy.options[1]],
        evidence: {
          ...evidence,
          basis,
          wallGap: basis === "gap",
          wall: null,
          defaultKey: "reading:utc",
        },
      },
    ];
    api.card.mockResolvedValue(card);
    renderIt();
    const flight = await screen.findByTestId("zone-choice-f1-semantics");
    expect(within(flight).getByText(new RegExp("legacy[.]" + basis + "$"))).toBeInTheDocument();
    expect(screen.getByText(new RegExp("basis[.]" + basis + "$"))).toBeInTheDocument();
  });

  it("distinguishes identical wall clocks by offsets and elapsed minutes", async () => {
    const card = cardOf();
    card.sections.legacy_fake_utc.rows = [
      {
        ...legacy,
        options: [120, 60].map((offset, i) => ({
          ...legacy.options[0],
          key: i ? "reading:wall|fold:arr-later" : "reading:wall",
          flight: {
            departure: "2026-10-25 02:15 (UTC+02:00)",
            arrival: "2026-10-25 02:40 (UTC+0" + offset / 60 + ":00)",
            minutes: i ? 85 : 25,
          },
        })),
      },
    ];
    api.card.mockResolvedValue(card);
    renderIt();
    const flight = await screen.findByTestId("zone-choice-f1-semantics");
    for (const text of [
      /02:15 .*UTC\+02:00.*02:40 .*UTC\+02:00.*25 min/,
      /02:15 .*UTC\+02:00.*02:40 .*UTC\+01:00.*85 min/,
    ]) {
      expect(within(flight).getByRole("radio", { name: text })).toBeInTheDocument();
    }
  });

  it("shows both readings of a legacy flight with the flight-time check and the document", async () => {
    renderIt();
    const flight = await screen.findByTestId("zone-choice-f1-semantics");
    // The UTC reading lands before departure in New York: flagged as not fitting the distance.
    expect(within(flight).getByText("10.04.2026 08:45")).toBeInTheDocument();
    expect(within(flight).getByText(/legacy\.fits|passt zur|fits the/)).toBeInTheDocument();
    expect(
      within(flight).getByText(/legacy\.doesNotFit|passt nicht|does not fit/)
    ).toBeInTheDocument();
    expect(within(flight).getByRole("link", { name: "Buchung-Muster.pdf" })).toHaveAttribute(
      "href",
      "/api/v1/documents/d1/file"
    );
  });

  it("names the flight by its route and says why it gets its reading", async () => {
    renderIt();
    const line = await screen.findByTestId("zone-legacy-f1");
    expect(within(line).getAllByText(/XX100 · FRA → JFK/).length).toBeGreaterThan(0);
    expect(within(line).getByText(/basis\.flightTime|Flugzeit|flight time/)).toBeInTheDocument();
  });

  it("flags a document whose clocks fit neither reading", async () => {
    api.card.mockResolvedValue({
      ...cardOf(),
      sections: {
        legacy_fake_utc: {
          count: 1,
          rows: [
            {
              ...legacy,
              evidence: {
                ...evidence,
                documentClocks: ["11:30"],
                documentsContradict: true,
              } as unknown as Record<string, unknown>,
            },
          ],
        },
      },
    });
    renderIt();
    const flight = await screen.findByTestId("zone-choice-f1-semantics");
    expect(
      within(flight).getByText(/documentContradicts|passt zu keiner|neither reading/)
    ).toBeTruthy();
  });

  it("confirms with exactly the picked answers; 'leave as is' is sent as keep", async () => {
    api.confirm.mockResolvedValue(undefined);
    renderIt();
    const flight = await screen.findByTestId("zone-choice-f1-semantics");
    const [, utc] = within(flight).getAllByRole("radio");
    await userEvent.click(utc);
    const border = screen.getByTestId("zone-choice-c1-row");
    await userEvent.click(within(border).getAllByRole("radio")[1]);
    const gapRow = screen.getByTestId("zone-choice-s1-row");
    await userEvent.click(within(gapRow).getAllByRole("radio")[2]);
    await userEvent.click(confirmButton() as HTMLElement);
    expect(api.confirm).toHaveBeenCalledWith(
      "run-1",
      "b".repeat(64),
      {
        "r-legacy": "reading:utc",
        "r-border": "zone:Europe/Berlin",
        "r-gap": "keep",
      },
      { includeUnseen: false }
    );
  });

  it("says on the card when the server refuses the picks", async () => {
    api.confirm.mockRejectedValue({ response: { status: 400 } });
    renderIt();
    const border = await screen.findByTestId("zone-choice-c1-row");
    await userEvent.click(within(border).getAllByRole("radio")[0]);
    await userEvent.click(confirmButton() as HTMLElement);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /fehlgeschlagen|failed|errors\.confirm/i
    );
  });

  it("disables the picks once the card's run is no longer open", async () => {
    api.card.mockResolvedValue(cardOf("applied"));
    renderIt();
    // An applied run is one line first; its entries sit behind "Details".
    await userEvent.click(await screen.findByRole("button", { name: /applied\.details|Details/ }));
    const border = await screen.findByTestId("zone-choice-c1-row");
    for (const radio of within(border).getAllByRole("radio")) expect(radio).toBeDisabled();
    expect(confirmButton()).toBeNull();
  });
});

describe("ZoneCompletionSection — a failed run with picked entries", () => {
  it("still offers the retry when only picks were confirmed (Codex review)", async () => {
    vi.resetAllMocks();
    const failed = cardOf("dry_run");
    api.card.mockResolvedValue({
      ...failed,
      run: { ...failed.run, status: "failed", error: "boom" },
    });
    api.confirm.mockResolvedValue(undefined);
    renderIt();
    await userEvent.click(
      (await screen.findByRole("button", { name: /Übernehmen|Apply|confirm/ })) as HTMLElement
    );
    expect(api.confirm).toHaveBeenCalledWith("run-1", "b".repeat(64), {}, { includeUnseen: false });
  });
});

describe("ZoneCompletionSection — forgejo#446", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.confirm.mockResolvedValue(undefined);
  });

  it("names the entries the card does not list and takes them only when the box is ticked", async () => {
    api.card.mockResolvedValue({ ...cardOf(), unseenChoices: 7 });
    renderIt();
    const box = await screen.findByRole("checkbox", {
      name: /includeUnseen|nicht aufgelisteten|not listed/,
    });
    expect(box).not.toBeChecked();
    await userEvent.click(
      within(screen.getByTestId("zone-choice-c1-row")).getAllByRole("radio")[0]
    );
    await userEvent.click(confirmButton() as HTMLElement);
    expect(api.confirm).toHaveBeenLastCalledWith("run-1", "b".repeat(64), expect.any(Object), {
      includeUnseen: false,
    });
    await userEvent.click(box);
    await userEvent.click(
      within(screen.getByTestId("zone-choice-c1-row")).getAllByRole("radio")[0]
    );
    await userEvent.click(confirmButton() as HTMLElement);
    expect(api.confirm).toHaveBeenLastCalledWith("run-1", "b".repeat(64), expect.any(Object), {
      includeUnseen: true,
    });
  });

  it("offers no bulk box when the card lists everything", async () => {
    api.card.mockResolvedValue({ ...cardOf(), unseenChoices: 0 });
    renderIt();
    await screen.findByTestId("zone-choice-c1-row");
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("starts an entry the account left as it is on 'leave as is' after a reload", async () => {
    const kept = { ...legacy, status: "kept" };
    api.card.mockResolvedValue({
      ...cardOf(),
      sections: { legacy_fake_utc: { count: 1, rows: [kept] } },
    });
    renderIt();
    const flight = await screen.findByTestId("zone-choice-f1-semantics");
    const checked = (within(flight).getAllByRole("radio") as HTMLInputElement[]).filter(
      (r) => r.checked
    );
    expect(checked.map((r) => r.value)).toEqual(["keep"]);
  });

  it("offers the undo after a run failed half-way, not before anything was written", async () => {
    const failed = cardOf();
    api.card.mockResolvedValue({
      ...failed,
      run: { ...failed.run, status: "failed", applied: 3, error: "boom" },
    });
    renderIt();
    expect(
      await screen.findByRole("button", { name: /actions\.undo|Rückgängig|Undo/ })
    ).toBeInTheDocument();
  });

  it("says a repeated hour on the flight", async () => {
    api.card.mockResolvedValue({
      ...cardOf(),
      sections: {
        legacy_fake_utc: {
          count: 1,
          rows: [
            {
              ...legacy,
              evidence: { ...evidence, wallAmbiguous: true } as unknown as Record<string, unknown>,
            },
          ],
        },
      },
    });
    renderIt();
    const flight = await screen.findByTestId("zone-choice-f1-semantics");
    expect(within(flight).getByText(/legacy\.ambiguous|zweimal|happens twice/)).toBeTruthy();
  });
});
