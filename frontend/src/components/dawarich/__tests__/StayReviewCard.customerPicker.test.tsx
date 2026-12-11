import { screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect, vi, beforeEach } from "vitest";
import StayReviewCard from "../StayReviewCard";
import { renderOpen } from "./renderOpen";
import type { CustomerHit, DawarichStay } from "../../../lib/api/dawarichStays";
import { dawarichStaysApi } from "../../../lib/api/dawarichStays";

vi.mock("../../../hooks/useTranslation", () => ({
  useTranslation: () => ({
    t: (key: string, v?: Record<string, unknown>) => (v?.text ? `${key}:${v.text}` : key),
  }),
}));
vi.mock("../../../hooks/useIsDemoAccount", () => ({ useIsDemoAccount: () => false }));
vi.mock("../../../lib/api/dawarichStays", () => ({
  dawarichStaysApi: { accept: vi.fn(), reject: vi.fn(), searchCustomers: vi.fn() },
}));
vi.mock("../StayIdentityPanel", () => ({ default: () => null }));

const row = {
  id: "finding",
  status: "pending",
  name: null,
  startAt: "2026-10-10T14:50:00Z",
  endAt: "2026-10-10T15:20:00Z",
  sourceStartAt: "2026-10-10T14:50:00Z",
  sourceEndAt: "2026-10-10T15:20:00Z",
  sourceLat: 52.5,
  sourceLon: 13.4,
  lat: 52.5,
  lon: 13.4,
  zone: "Europe/Berlin",
  pointCount: 4,
  placeId: null,
  tripId: null,
  visitId: null,
  visit: null,
  detectedAt: "2026-10-11T00:00:00Z",
  resolvedAt: null,
  evidence: { source: "dawarich", zone: "Europe/Berlin", uncertainties: [], maxGapMinutes: 5 },
} as unknown as DawarichStay;
const choices = { places: [], trips: [] };
const hit = (over: Partial<CustomerHit>): CustomerHit => ({
  key: "k",
  name: "Sonnenfeld AG",
  address: "Musterweg 3",
  source: "calendar",
  sourceName: "Arbeit",
  why: { code: "sameDay", distanceM: null },
  lat: null,
  lon: null,
  placeId: null,
  pluginRef: null,
  purpose: null,
  ...over,
});
const search = vi.mocked(dawarichStaysApi.searchCustomers);
beforeEach(() => vi.clearAllMocks());
const mount = () =>
  renderOpen(
    <MemoryRouter>
      <StayReviewCard row={row} choices={choices} onDone={vi.fn()} />
    </MemoryRouter>
  );
const nameInput = () => screen.getByLabelText("trips:dawarichStays.name") as HTMLInputElement;

describe("customer picker on the review card", () => {
  it("lists hits with source and reason and takes the chosen customer's name over", async () => {
    search.mockResolvedValue({ hits: [hit({})], truncated: false });
    mount();
    fireEvent.click(screen.getByText("trips:dawarichStays.customer.button"));
    expect(await screen.findByText(/Sonnenfeld AG/)).toBeTruthy();
    expect(
      screen.getByText(/trips:dawarichStays.customer.source.calendar \(Arbeit\)/)
    ).toBeTruthy();
    expect(screen.getByText(/trips:dawarichStays.customer.why.sameDay/)).toBeTruthy();
    expect(search).toHaveBeenCalledWith({ stayId: "finding" }, expect.anything());
    fireEvent.click(screen.getByText(/Sonnenfeld AG/));
    expect(nameInput().value).toBe("Sonnenfeld AG");
  });

  it("sends the plugin reference of a stored candidate on accept", async () => {
    const withPlugin = {
      ...row,
      evidence: {
        ...row.evidence,
        plugins: [
          {
            pluginId: "p1",
            pluginName: "Projektarchiv",
            name: "Nordlicht",
            externalRef: "P-1",
            confidence: 0.9,
          },
        ],
      },
    } as unknown as DawarichStay;
    search.mockResolvedValue({
      hits: [
        hit({
          name: "Nordlicht",
          source: "plugin",
          pluginRef: { pluginId: "p1", externalRef: "P-1" },
        }),
      ],
      truncated: false,
    });
    vi.mocked(dawarichStaysApi.accept).mockResolvedValue(undefined);
    renderOpen(
      <MemoryRouter>
        <StayReviewCard row={withPlugin} choices={choices} onDone={vi.fn()} />
      </MemoryRouter>
    );
    fireEvent.click(screen.getByText("trips:dawarichStays.customer.button"));
    fireEvent.click(await screen.findByText(/Nordlicht/));
    fireEvent.click(screen.getByText("trips:dawarichStays.accept"));
    await waitFor(() => expect(dawarichStaysApi.accept).toHaveBeenCalled());
    expect(vi.mocked(dawarichStaysApi.accept).mock.calls[0][1]).toMatchObject({
      name: "Nordlicht",
      pluginRef: { pluginId: "p1", externalRef: "P-1" },
    });
  });

  it("'Keiner' lets the taken-over customer go and free text sets the name", async () => {
    search.mockResolvedValue({ hits: [hit({})], truncated: false });
    mount();
    fireEvent.click(screen.getByText("trips:dawarichStays.customer.button"));
    fireEvent.click(await screen.findByText(/Sonnenfeld AG/));
    expect(nameInput().value).toBe("Sonnenfeld AG");
    fireEvent.click(screen.getByText("trips:dawarichStays.customer.button"));
    fireEvent.click(await screen.findByText("trips:dawarichStays.customer.none"));
    expect(nameInput().value).toBe("");
    fireEvent.click(screen.getByText("trips:dawarichStays.customer.button"));
    fireEvent.change(screen.getByLabelText("trips:dawarichStays.customer.search"), {
      target: { value: "Eigener Kunde" },
    });
    fireEvent.click(await screen.findByText("trips:dawarichStays.customer.free:Eigener Kunde"));
    expect(nameInput().value).toBe("Eigener Kunde");
  });

  it("gives the stay's own position back when a located customer is replaced by a mail hit", async () => {
    search.mockResolvedValue({
      hits: [
        hit({ key: "a", name: "Mit Ort", lat: 48.1, lon: 11.5, source: "plugin" }),
        hit({ key: "b", name: "Nur Mail", source: "mail" }),
      ],
      truncated: false,
    });
    mount();
    const lat = () =>
      (screen.getByLabelText("trips:dawarichStays.latitude") as HTMLInputElement).value;
    fireEvent.click(screen.getByText("trips:dawarichStays.customer.button"));
    fireEvent.click(await screen.findByText(/Mit Ort/));
    expect(lat()).toBe("48.1");
    fireEvent.click(screen.getByText("trips:dawarichStays.customer.button"));
    fireEvent.click(await screen.findByText(/Nur Mail/));
    expect(lat()).toBe("52.5");
  });

  it("says a failed search as itself instead of an empty list", async () => {
    search.mockRejectedValue(new Error("boom"));
    mount();
    fireEvent.click(screen.getByText("trips:dawarichStays.customer.button"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "trips:dawarichStays.customer.failed"
    );
    expect(screen.queryByText("trips:dawarichStays.customer.empty")).toBeNull();
  });

  it("is absent once the finding is answered", () => {
    renderOpen(
      <MemoryRouter>
        <StayReviewCard row={{ ...row, status: "accepted" }} choices={choices} onDone={vi.fn()} />
      </MemoryRouter>
    );
    expect(screen.queryByTestId("customer-picker")).toBeNull();
  });
});
