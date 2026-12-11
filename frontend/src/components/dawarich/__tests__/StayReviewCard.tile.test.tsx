import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import StayReviewCard from "../StayReviewCard";
import { dawarichStaysApi, type DawarichStay } from "../../../lib/api/dawarichStays";

/**
 * The stay tile (owner, 2026-12-11, design B): "Was war das?" as four buttons,
 * one tap answers, five seconds to take it back. The card before it was a page
 * of facts and a whole form per stop.
 */
vi.mock("../../../hooks/useTranslation", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../StayIdentityPanel", () => ({ default: () => null }));
vi.mock("../StayTileMap", () => ({ default: () => null }));
vi.mock("../../inbox/track/TrackSectionPanel", () => ({ default: () => null }));
vi.mock("../../../lib/api/dawarichStays", () => ({
  dawarichStaysApi: { accept: vi.fn(), reject: vi.fn(), searchCustomers: vi.fn() },
}));

const row = {
  id: "finding",
  status: "pending",
  name: "Rasthaus",
  startAt: "2026-10-10T12:22:00Z",
  endAt: "2026-10-10T12:43:00Z",
  sourceStartAt: "2026-10-10T12:22:00Z",
  sourceEndAt: "2026-10-10T12:43:00Z",
  sourceLat: 50.1,
  sourceLon: 9.2,
  lat: 50.1,
  lon: 9.2,
  zone: "Europe/Berlin",
  pointCount: 2,
  placeId: null,
  tripId: "trip-1",
  visitId: null,
  visit: null,
  detectedAt: "2026-10-11T00:00:00Z",
  resolvedAt: null,
  evidence: {
    source: "travtrack",
    zone: "Europe/Berlin",
    uncertainties: [],
    maxGapMinutes: 5,
    chargerNearby: { name: "Schnelllader" },
  },
} as unknown as DawarichStay;
const choices = { places: [], trips: [{ id: "trip-1", name: "Dienstreise" }] };

const mount = (over: Partial<DawarichStay> = {}) =>
  render(
    <MemoryRouter>
      <StayReviewCard row={{ ...row, ...over }} choices={choices} onDone={vi.fn()} />
    </MemoryRouter>
  );
const tap = (id: string) => fireEvent.click(screen.getByTestId(`stay-answer-${id}`));
const wait = () => act(async () => void (await vi.advanceTimersByTimeAsync(5_000)));
const accept = vi.mocked(dawarichStaysApi.accept);
const reject = vi.mocked(dawarichStaysApi.reject);

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe("stay tile", () => {
  it("asks with four buttons and shows no form", () => {
    mount();
    for (const id of ["charging", "customer", "place", "none"])
      expect(screen.getByTestId(`stay-answer-${id}`)).toBeTruthy();
    expect(screen.queryByLabelText("trips:dawarichStays.latitude")).toBeNull();
    expect(screen.queryByTestId("customer-picker")).toBeNull();
  });

  it("preselects charging at a charger and names the tile after it", () => {
    mount();
    expect(screen.getByTestId("stay-answer-charging").className).toContain("btn-primary");
    expect(screen.getByRole("heading").textContent).toBe("Schnelllader");
  });

  it("saves one tap as a charging stop on the trip, after five seconds", async () => {
    mount();
    tap("charging");
    expect(accept).not.toHaveBeenCalled();
    expect(screen.getByTestId("stay-undo").textContent).toContain("Dienstreise");
    await wait();
    expect(accept).toHaveBeenCalledWith(
      "finding",
      expect.objectContaining({ name: "Schnelllader", stopKind: "charging", tripId: "trip-1" })
    );
  });

  it("sends nothing when the tap is taken back", async () => {
    mount();
    tap("none");
    fireEvent.click(screen.getByText("trips:dawarichStays.tile.undo"));
    await wait();
    expect(reject).not.toHaveBeenCalled();
    expect(screen.getByTestId("stay-answer-none")).toBeTruthy();
  });

  it("sends the answer at once when the tile goes away", () => {
    const view = mount();
    tap("none");
    view.unmount();
    expect(reject).toHaveBeenCalledWith("finding");
  });

  it("keeps the stop's own name for 'Ort'", async () => {
    mount();
    tap("place");
    await wait();
    expect(accept).toHaveBeenCalledWith(
      "finding",
      expect.objectContaining({ name: "Rasthaus", placeId: null })
    );
    expect(accept.mock.calls[0][1]).not.toHaveProperty("stopKind", "charging");
  });

  it("opens the details instead of saving a place without a name", async () => {
    mount({ name: null, evidence: { ...row.evidence, chargerNearby: undefined } });
    tap("place");
    await wait();
    expect(accept).not.toHaveBeenCalled();
    expect(screen.getByLabelText("trips:dawarichStays.name")).toBeTruthy();
  });

  it("offers the customer search only under 'Kunde' and saves the pick", async () => {
    vi.mocked(dawarichStaysApi.searchCustomers).mockResolvedValue({
      hits: [
        {
          key: "k",
          name: "Sonnenfeld AG",
          address: null,
          source: "calendar",
          sourceName: null,
          why: { code: "sameDay", distanceM: null },
          lat: null,
          lon: null,
          placeId: null,
          pluginRef: null,
          purpose: null,
        },
      ],
      truncated: false,
    });
    mount();
    tap("customer");
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    fireEvent.click(screen.getByText(/Sonnenfeld AG/));
    await wait();
    expect(accept).toHaveBeenCalledWith(
      "finding",
      expect.objectContaining({ name: "Sonnenfeld AG" })
    );
    expect(accept.mock.calls[0][1]).not.toHaveProperty("stopKind", "charging");
  });

  it("says why saving failed and asks again", async () => {
    accept.mockRejectedValue(new Error("offline"));
    mount();
    tap("charging");
    await wait();
    expect(screen.getByRole("alert").textContent).toBe("trips:dawarichStays.error");
    expect(screen.getByTestId("stay-answer-charging")).toBeTruthy();
  });

  it("drops a waiting answer when the details are opened instead", async () => {
    mount();
    tap("none");
    fireEvent.click(screen.getByTestId("stay-details-toggle"));
    await wait();
    expect(reject).not.toHaveBeenCalled();
  });

  it("saves a plugin customer picked under 'Kunde'", async () => {
    vi.mocked(dawarichStaysApi.searchCustomers).mockResolvedValue({ hits: [], truncated: false });
    const plugins = [
      {
        pluginId: "p1",
        pluginName: "Archiv",
        name: "Nordlicht",
        externalRef: "ref-1",
        distanceM: 20,
      },
    ] as unknown as NonNullable<DawarichStay["evidence"]["plugins"]>;
    mount({ evidence: { ...row.evidence, plugins } });
    tap("customer");
    fireEvent.click(screen.getByText("suggestionSources:inbox.plugins.pick"));
    await wait();
    expect(accept).toHaveBeenCalledWith(
      "finding",
      expect.objectContaining({
        name: "Nordlicht",
        pluginRef: { pluginId: "p1", externalRef: "ref-1" },
      })
    );
  });

  it("keeps 'charging' when the stop still needs a name", async () => {
    mount({ name: null, evidence: { ...row.evidence, chargerNearby: undefined } });
    tap("charging");
    fireEvent.change(screen.getByLabelText("trips:dawarichStays.name"), {
      target: { value: "Ladepark" },
    });
    await act(async () => void fireEvent.click(screen.getByText("trips:dawarichStays.accept")));
    expect(accept).toHaveBeenCalledWith(
      "finding",
      expect.objectContaining({ name: "Ladepark", stopKind: "charging" })
    );
  });

  it("shows the customer search also when the details were open", async () => {
    vi.mocked(dawarichStaysApi.searchCustomers).mockResolvedValue({ hits: [], truncated: false });
    mount();
    fireEvent.click(screen.getByTestId("stay-details-toggle"));
    tap("customer");
    expect(screen.queryByTestId("stay-details")).toBeNull();
    expect(screen.getByTestId("customer-picker")).toBeTruthy();
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)));
  });
});
