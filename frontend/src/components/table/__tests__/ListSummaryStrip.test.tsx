/**
 * Numbers are a claim. The strip must not make one while the list has nothing
 * trustworthy behind it.
 *
 * Found in UAT with the API unreachable: the cruise list showed
 * "0 Kreuzfahrten · 0 Hafenanläufe · 0 Seetage · 0 Reedereien" directly above
 * "Die Kreuzfahrten konnten nicht geladen werden" — four zeros reading as facts
 * about an empty logbook, on top of a sentence saying we do not know.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import ListSummaryStrip from "../ListSummaryStrip";

const figures = [
  { key: "cruises", value: "0", label: "Kreuzfahrten" },
  { key: "seaDays", value: "0", label: "Seetage" },
];

describe("ListSummaryStrip", () => {
  // A figure that leaves rows out must be able to say so. The airline count is
  // the case: the flights table derives a carrier from the flight number for
  // the logo, while the count counts the airlines a row records — so a row can
  // wear a Lufthansa tile and not be in the number beside it. Measured on
  // 2.7.0-beta.1: two brands in the rows, "1 AIRLINES" in the header.
  it("carries a figure's note beside its label, and nothing when there is none", () => {
    const { rerender } = render(
      <ListSummaryStrip
        figures={[{ key: "airlines", value: "1", label: "Airlines", note: "+2 ohne Angabe" }]}
        filtered={false}
        filteredLabel="gefiltert"
      />
    );
    expect(screen.getByText("1")).toBeInTheDocument();
    expect(screen.getByText("+2 ohne Angabe")).toBeInTheDocument();
    // Dimming the muted caption colour again fell below 4.5:1 (axe color-contrast on /flights).
    expect(screen.getByText("+2 ohne Angabe").style.opacity).toBe("");

    rerender(
      <ListSummaryStrip
        figures={[{ key: "airlines", value: "3", label: "Airlines" }]}
        filtered={false}
        filteredLabel="gefiltert"
      />
    );
    expect(screen.queryByText(/ohne Angabe/)).not.toBeInTheDocument();
  });

  it("shows the figures for the rows on screen", () => {
    render(
      <ListSummaryStrip
        figures={[{ key: "cruises", value: "22", label: "Kreuzfahrten" }]}
        filtered={false}
        filteredLabel="gefiltert"
      />
    );
    expect(screen.getByText("22")).toBeInTheDocument();
    expect(screen.queryByTestId("list-summary-filtered")).not.toBeInTheDocument();
  });

  it("marks itself as filtered, because then it counts something narrower", () => {
    render(<ListSummaryStrip figures={figures} filtered filteredLabel="gefiltert" />);
    expect(screen.getByTestId("list-summary-filtered").textContent).toBe("gefiltert");
  });

  it("renders NOTHING while the list is unknown — no zeros over an error", () => {
    const { container } = render(
      <ListSummaryStrip figures={figures} filtered={false} filteredLabel="gefiltert" unknown />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing when a domain offers no figures", () => {
    const { container } = render(
      <ListSummaryStrip figures={[]} filtered={false} filteredLabel="gefiltert" />
    );
    expect(container).toBeEmptyDOMElement();
  });

  // UAT rc.45: the lists' totals did not say what the purpose setting hides.
  it("says under the totals how many entries of its area are hidden", async () => {
    const { purposeApi } = await import("../../../lib/api/purpose");
    const hidden = vi
      .spyOn(purposeApi, "hidden")
      .mockResolvedValue({ flight: { business: 3 }, lodging: { business: 9 } });
    render(
      <ListSummaryStrip
        figures={[{ key: "n", value: "12", label: "Flüge" }]}
        filtered={false}
        filteredLabel="gefiltert"
        purposeDomain="flight"
      />
    );
    expect(await screen.findByTestId("purpose-hidden-hint")).toHaveTextContent(
      "purpose:hidden.business"
    );
    hidden.mockRestore();
  });
});
