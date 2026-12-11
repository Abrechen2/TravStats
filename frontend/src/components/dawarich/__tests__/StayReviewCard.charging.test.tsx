import { fireEvent, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import StayReviewCard from "../StayReviewCard";
import { renderOpen } from "./renderOpen";
import { dawarichStaysApi, type DawarichStay } from "../../../lib/api/dawarichStays";

/**
 * "Wahrscheinlich Laden" (owner 2026-12-09): a short stop at a place the owner confirmed as
 * charging before starts the accept form with that place and "charging" — ahead of the plugin
 * customer 117 m away that the evidence day offered alone.
 */
vi.mock("../../../hooks/useTranslation", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key} ${JSON.stringify(params)}` : key,
  }),
}));
vi.mock("../StayIdentityPanel", () => ({ default: () => null }));
vi.mock("../../inbox/track/TrackSectionPanel", () => ({ default: () => null }));
vi.mock("../../../lib/api/dawarichStays", () => ({
  dawarichStaysApi: { accept: vi.fn(), reject: vi.fn() },
}));
vi.mock("../../../lib/api/suggestionPlugins", () => ({
  suggestionPluginsApi: { reask: vi.fn(async () => 1) },
}));

const base = {
  id: "finding",
  status: "pending",
  name: "Santo",
  startAt: "2026-11-10T13:35:00Z",
  endAt: "2026-11-10T13:56:00Z",
  sourceStartAt: "2026-11-10T13:35:00Z",
  sourceEndAt: "2026-11-10T13:56:00Z",
  sourceLat: 47.8767,
  sourceLon: 11.7315,
  lat: 47.8777,
  lon: 11.7315,
  zone: "Europe/Berlin",
  pointCount: 0,
  placeId: null,
  tripId: null,
  visitId: null,
  visit: null,
  detectedAt: "2026-11-11T00:00:00Z",
  resolvedAt: null,
  evidence: {
    source: "travtrack",
    zone: "Europe/Berlin",
    maxGapMinutes: 0,
    uncertainties: [],
  },
} as unknown as DawarichStay;

const learnedRow = {
  ...base,
  evidence: {
    ...base.evidence,
    learnedKind: {
      kind: "charging",
      count: 2,
      confidence: 0.85,
      place: { id: "place-1", name: "Fastned Holzkirchen", lat: 47.8767, lon: 11.7315 },
      distanceM: 3,
    },
  },
} as unknown as DawarichStay;

const mount = (row: DawarichStay) =>
  renderOpen(
    <MemoryRouter>
      <StayReviewCard row={row} choices={{ places: [], trips: [] }} onDone={vi.fn()} />
    </MemoryRouter>
  );

beforeEach(() => vi.clearAllMocks());

describe("a stop at a place confirmed as charging", () => {
  it("starts with the learned charger and charging ticked, and sends both", async () => {
    vi.mocked(dawarichStaysApi.accept).mockResolvedValue(undefined as never);
    mount(learnedRow);
    expect(screen.getByTestId("stay-charging").textContent).toContain(
      "suggestionSources:inbox.charging.likely"
    );
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByText("trips:dawarichStays.accept"));
    await waitFor(() =>
      expect(dawarichStaysApi.accept).toHaveBeenCalledWith(
        "finding",
        expect.objectContaining({
          placeId: "place-1",
          name: "Fastned Holzkirchen",
          stopKind: "charging",
        })
      )
    );
  });

  it("drops the charging preset when the owner picks a plugin customer instead (codex review)", async () => {
    vi.mocked(dawarichStaysApi.accept).mockResolvedValue(undefined as never);
    const withCustomer = {
      ...learnedRow,
      evidence: {
        ...learnedRow.evidence,
        plugins: [
          {
            pluginId: "11111111-1111-4111-8111-111111111111",
            pluginName: "Kunden",
            name: "Santo",
            lat: 47.8777,
            lon: 11.7315,
            externalRef: "s1",
            confidence: 0.61,
            reason: "distance",
          },
        ],
      },
    } as unknown as DawarichStay;
    mount(withCustomer);
    fireEvent.click(screen.getByText("suggestionSources:inbox.plugins.pick"));
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
  });

  it("lets the owner untick it, which is sent as 'not charging'", async () => {
    vi.mocked(dawarichStaysApi.accept).mockResolvedValue(undefined as never);
    mount(learnedRow);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByText("trips:dawarichStays.accept"));
    await waitFor(() =>
      expect(dawarichStaysApi.accept).toHaveBeenCalledWith(
        "finding",
        expect.objectContaining({ stopKind: null })
      )
    );
  });

  it("without anything learned says nothing about charging until the owner ticks it", async () => {
    vi.mocked(dawarichStaysApi.accept).mockResolvedValue(undefined as never);
    mount(base);
    expect(screen.getByTestId("stay-charging").textContent).not.toContain("likely");
    fireEvent.click(screen.getByText("trips:dawarichStays.accept"));
    await waitFor(() => expect(dawarichStaysApi.accept).toHaveBeenCalled());
    expect(vi.mocked(dawarichStaysApi.accept).mock.calls[0][1]).not.toHaveProperty("stopKind");
  });
});
