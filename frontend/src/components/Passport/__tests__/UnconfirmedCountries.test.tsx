import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { germanUseTranslation } from "../../../__tests__/helpers/germanT";
import UnconfirmedCountries from "../UnconfirmedCountries";

vi.mock("../../../hooks/useTranslation", () => ({
  useTranslation: () => germanUseTranslation(),
}));

/**
 * Unconfirmed track countries name their source (TravTrack plan E6): a
 * Dawarich-only list reads exactly as before TravTrack; TravTrack's
 * observations are their own entries, never merged into Dawarich's.
 */
const row = (code: string, source: "dawarich" | "travtrack") => ({
  code,
  source,
  reason: "ground-unconfirmed" as const,
  observedDays: 2,
  pointCount: 30,
  firstDate: "2026-10-12",
  lastDate: "2026-10-13",
});

describe("UnconfirmedCountries", () => {
  it("a Dawarich-only list keeps its Dawarich wording", () => {
    render(<UnconfirmedCountries countries={[row("EE", "dawarich")]} locale="de" />);
    expect(screen.getByText(/Diese Dawarich-Standorte/)).toBeInTheDocument();
    expect(screen.getByText(/^Dawarich · Standorttage: 2/)).toBeInTheDocument();
  });

  it("names TravTrack's entries as TravTrack's, beside Dawarich's for the same country", () => {
    render(
      <UnconfirmedCountries
        countries={[row("EE", "dawarich"), row("EE", "travtrack")]}
        locale="de"
      />
    );
    expect(screen.getByText(/Aufenthalt von einer Stunde/)).toBeInTheDocument();
    expect(screen.getByText(/^Dawarich · Standorttage/)).toBeInTheDocument();
    expect(screen.getByText(/^TravTrack · Standorttage/)).toBeInTheDocument();
  });

  it("confirms a country with one tap through the override, with the first observed day", async () => {
    const onReview = vi.fn().mockResolvedValue(undefined);
    render(
      <UnconfirmedCountries countries={[row("TD", "travtrack")]} locale="de" onReview={onReview} />
    );
    expect(screen.getByTestId("confirm-hint")).toHaveTextContent("Bestätigen = Bodenkontakt.");
    fireEvent.click(screen.getByRole("button", { name: "Bestätigen" }));
    await waitFor(() => expect(onReview).toHaveBeenCalledWith("TD", "ground", "2026-10-12"));
  });

  it("dismisses a country, and says so when the save fails", async () => {
    const onReview = vi.fn().mockRejectedValue(new Error("500"));
    render(
      <UnconfirmedCountries countries={[row("TD", "travtrack")]} locale="de" onReview={onReview} />
    );
    fireEvent.click(screen.getByRole("button", { name: "Verwerfen" }));
    await waitFor(() => expect(onReview).toHaveBeenCalledWith("TD", "excluded", "2026-10-12"));
    expect(await screen.findByText(/konnte nicht gespeichert werden/)).toBeInTheDocument();
  });
});
