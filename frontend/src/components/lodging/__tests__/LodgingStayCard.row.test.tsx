import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { LodgingStay } from "../../../types/lodging";

vi.mock("../../../lib/api/entryPhotos", () => ({
  listEntryPhotos: vi.fn().mockResolvedValue([]),
  getEntryPhotoSuggestions: vi.fn(),
  linkEntryPhotos: vi.fn(),
  removeEntryPhoto: vi.fn(),
  removeAutoEntryPhotos: vi.fn(),
  clearEntryPhotoRefusals: vi.fn(),
}));
vi.mock("../../documents/DocumentsSection", () => ({ default: () => null }));

import { LodgingStayCard } from "../LodgingStayCard";
import { LodgingStaysList } from "../LodgingStaysList";

const stay = (id: string, over: Partial<LodgingStay> = {}): LodgingStay =>
  ({
    id,
    lodgingId: "l1",
    checkIn: "2024-06-01T00:00:00.000Z",
    checkOut: "2024-06-05T00:00:00.000Z",
    datePrecision: "DAY",
    checkInTime: null,
    checkOutTime: null,
    nights: null,
    status: "completed",
    board: "none",
    currency: "EUR",
    totalPrice: null,
    totalPriceBase: null,
    ratingOverall: 4,
    ...over,
  }) as unknown as LodgingStay;

describe("LodgingStayCard as a compact row", () => {
  it("has exactly one ⋯ menu, also while open, and it carries every action plus 'Fotos verwalten'", async () => {
    render(
      <LodgingStayCard
        stay={stay("s1")}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onProvenanceSaved={vi.fn()}
        onHistoryRestored={vi.fn()}
      />
    );
    await userEvent.click(screen.getByTestId("stay-toggle-s1"));
    await screen.findByTestId("entry-photos");
    expect(document.querySelectorAll('[data-testid^="stay-menu-"]')).toHaveLength(1);
    expect(screen.queryByTestId("entry-photos-menu")).toBeNull();
    await userEvent.click(screen.getByTestId("stay-menu-s1"));
    for (const id of [
      "stay-edit-s1",
      "stay-photos-manage-s1",
      "stay-provenance-s1",
      "stay-delete-s1",
    ]) {
      expect(screen.getByTestId(id)).toBeInTheDocument();
    }
    await userEvent.click(screen.getByTestId("stay-photos-manage-s1"));
    expect(await screen.findByTestId("entry-photos-manage")).toBeInTheDocument();
  });

  it("shows the original AND the base amount in the collapsed row, from the stored snapshot rate", () => {
    render(
      <LodgingStayCard
        stay={stay("s1", {
          currency: "CHF",
          totalPrice: 132.99,
          totalPriceBase: 140.56,
          fxRate: 1.0569,
          fxRateDate: "2024-05-30",
          fxBaseCurrency: "EUR",
          fxSource: "ecb",
        })}
      />
    );
    const price = screen.getByTestId("stay-row-price-s1").textContent ?? "";
    expect(price).toMatch(/132[.,]99/);
    expect(price).toMatch(/CHF/);
    expect(price).toMatch(/140[.,]56/);
    expect(screen.queryByTestId("stay-fx-readout-s1")).toBeNull();
  });

  it("shows only the original when a foreign stay has no snapshot", () => {
    render(<LodgingStayCard stay={stay("s1", { currency: "USD", totalPrice: 780 })} />);
    expect(screen.getByTestId("stay-row-price-s1").textContent).toMatch(/780/);
    expect(screen.getByTestId("stay-row-price-s1").textContent).not.toContain("·");
  });
});

describe("LodgingStaysList", () => {
  const many = Array.from({ length: 120 }, (_, i) =>
    stay(`s${i}`, {
      checkIn: `2024-01-${String((i % 28) + 1).padStart(2, "0")}T00:00:00.000Z`,
      checkOut: `2024-01-${String((i % 28) + 2).padStart(2, "0")}T00:00:00.000Z`,
      bookingReference: `REF${i}`,
    })
  );
  const renderList = (stays: LodgingStay[]) =>
    render(
      <LodgingStaysList
        stays={stays}
        tripNameById={{}}
        renderRow={(s) => <div key={s.id} data-testid={`row-${s.id}`} />}
      />
    );

  it("renders 50 rows at a time and loads more on request", async () => {
    renderList(many);
    const box = screen.getByTestId("lodging-stays-scroll");
    expect(within(box).getAllByTestId(/^row-/)).toHaveLength(50);
    await userEvent.click(screen.getByTestId("lodging-stays-more"));
    expect(within(box).getAllByTestId(/^row-/)).toHaveLength(100);
  });

  it("searches the booking number and says when nothing matches", async () => {
    renderList(many);
    await userEvent.type(screen.getByTestId("lodging-stays-search"), "REF77");
    expect(screen.getAllByTestId(/^row-/).map((e) => e.getAttribute("data-testid"))).toEqual([
      "row-s77",
    ]);
    await userEvent.clear(screen.getByTestId("lodging-stays-search"));
    await userEvent.type(screen.getByTestId("lodging-stays-search"), "zzz");
    expect(screen.getByTestId("lodging-stays-none")).toBeInTheDocument();
  });

  it("sorts by price when asked", async () => {
    const stays = [
      stay("cheap", { totalPrice: 10, currency: "EUR" }),
      stay("dear", { totalPrice: 99, currency: "EUR" }),
    ];
    renderList(stays);
    await userEvent.selectOptions(screen.getByTestId("lodging-stays-sort"), "price");
    expect(screen.getAllByTestId(/^row-/).map((e) => e.getAttribute("data-testid"))).toEqual([
      "row-dear",
      "row-cheap",
    ]);
  });
});
