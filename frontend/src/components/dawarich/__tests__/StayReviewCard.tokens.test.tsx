import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import StayReviewCard from "../StayReviewCard";
import type { DawarichStay } from "../../../lib/api/dawarichStays";
import { STAY_UNCERTAINTY_CODES } from "../../../lib/stayUncertainty";
import de from "../../../i18n/resources/de/trips.json";
import en from "../../../i18n/resources/en/trips.json";

/**
 * A stop card showed "stays, uncertainly, stop, infrared": the key `uncertainty.stopInferred` had
 * no text, so the library printed the key's pieces. Every code the server can send is mapped in
 * DE and EN, an unknown one reads as a generic line, and a rendered card carries no raw token.
 */
vi.mock("../../../hooks/useTranslation", async () => {
  const { germanUseTranslationNs } = await import("../../../__tests__/helpers/germanT");
  return { useTranslation: germanUseTranslationNs };
});
vi.mock("../StayIdentityPanel", () => ({ default: () => null }));
vi.mock("../../inbox/track/TrackSectionPanel", () => ({ default: () => null }));
vi.mock("../../../lib/api/dawarichStays", () => ({
  dawarichStaysApi: { accept: vi.fn(), reject: vi.fn() },
}));

const row = (uncertainties: string[], category = "religious") =>
  ({
    id: "f",
    status: "pending",
    name: "Tempel",
    startAt: "2026-11-29T10:00:00Z",
    endAt: "2026-11-29T10:40:00Z",
    sourceStartAt: "2026-11-29T10:00:00Z",
    sourceEndAt: "2026-11-29T10:40:00Z",
    sourceLat: 1,
    sourceLon: 1,
    lat: 1,
    lon: 1,
    zone: "Europe/Berlin",
    pointCount: 0,
    detectedAt: "2026-11-29T11:00:00Z",
    evidence: {
      source: "travtrack",
      zone: "Europe/Berlin",
      maxGapMinutes: 0,
      uncertainties,
      readCoverage: "complete",
      explanation: {
        code: "stay.stop",
        params: {
          minutes: 40,
          observedMinutes: 30,
          inferredMinutes: 10,
          radiusM: 50,
          distanceM: 8,
        },
      },
      visit: {
        durationMs: 40 * 60_000,
        observedMs: 30 * 60_000,
        inferredMs: 10 * 60_000,
        venue: { name: "Tempel", source: "osm", osmRef: null, category },
        alternatives: [],
      },
    },
  }) as unknown as DawarichStay;

const RAW = /dawarichStays|uncertainty\.|\{\{|\btrips:|\bplaces:/;

describe("a stop card carries no raw token", () => {
  it("every uncertainty code the server sends has a DE and an EN line", () => {
    for (const code of [...STAY_UNCERTAINTY_CODES, "unknown"]) {
      expect(de.dawarichStays.uncertainty).toHaveProperty(code);
      expect(en.dawarichStays.uncertainty).toHaveProperty(code);
    }
  });

  it("the collapsed card is one short line with the actions, no explanation text", () => {
    render(
      <MemoryRouter>
        <StayReviewCard
          row={row(["stopInferred"])}
          choices={{ places: [], trips: [] }}
          onDone={vi.fn()}
        />
      </MemoryRouter>
    );
    expect(screen.getByTestId("stay-compact")).toHaveTextContent("Tempel");
    expect(screen.queryByTestId("stay-details")).toBeNull();
    expect(screen.queryByText(/Minuten an diesem Ort/)).toBeNull();
    expect(screen.getAllByRole("button").length).toBeGreaterThanOrEqual(2);
    expect(document.body.textContent ?? "").not.toMatch(RAW);
  });

  it("opened, a known and an unknown code and an unknown category print no raw key", () => {
    render(
      <MemoryRouter>
        <StayReviewCard
          row={row(["stopInferred", "somethingNew"], "an-unmapped-category")}
          choices={{ places: [], trips: [] }}
          onDone={vi.fn()}
        />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByTestId("stay-details-toggle"));
    const text = screen.getByTestId("stay-details").textContent ?? "";
    expect(text).toContain("angenommen, nicht gemessen");
    expect(text).toContain("Eine weitere Unsicherheit");
    expect(text).toContain("30 gemessen");
    expect(document.body.textContent ?? "").not.toMatch(RAW);
  });
});
