import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { FlightRow, FLIGHT_COLUMN_LAYOUT } from "../FlightRow";
import { FLIGHT_COLUMN_IDS, flightColumnLabel } from "../flightColumns";
import { pickHidden, Table, tableMinWidth } from "../../ui/Table";
import type { Flight, Trip } from "../../../types";
import de from "../../../i18n/resources/de/flights.json";
import en from "../../../i18n/resources/en/flights.json";

const columns = FLIGHT_COLUMN_IDS.map((key) => ({
  key,
  label: key,
  ...FLIGHT_COLUMN_LAYOUT[key],
}));

describe("flight table layout", () => {
  it.each([1366, 820, 1366 / 1.1])("fits a %s px container with fixed actions", (width) => {
    // Match ui.css: 14px gaps and 20px padding on each side.
    const hidden = pickHidden(columns, width, 14, 40);
    const shown = columns.filter(({ key }) => !hidden.has(key));
    expect(tableMinWidth(shown, 14, 40)).toBeLessThanOrEqual(width);
    expect(hidden.has("actions")).toBe(false);
    expect(FLIGHT_COLUMN_LAYOUT.actions).toMatchObject({ min: 124 });
    expect(columns.filter((column) => column.grow).map(({ key }) => key)).toEqual(["route"]);
    expect(FLIGHT_COLUMN_LAYOUT.duration.min).toBeGreaterThanOrEqual(112);
    expect(FLIGHT_COLUMN_LAYOUT.aircraft.min).toBeGreaterThanOrEqual(112);
  });

  it("preserves essential widths for horizontal scrolling at 820px with 110% zoom", () => {
    const hidden = pickHidden(columns, 820 / 1.1, 14, 40);
    const shown = columns.filter(({ key }) => !hidden.has(key));
    expect(shown.map(({ key }) => key)).toEqual(["airline", "route", "time", "status", "actions"]);
    expect(tableMinWidth(shown, 14, 40)).toBe(776);
  });

  it.each([
    [de, "Flugzeit"],
    [en, "Duration"],
  ] as const)("renders a unit-free duration header (%#)", (resource, label) => {
    const durationLabel = flightColumnLabel(() => resource.table.flightTime, "duration");
    render(
      <Table columns={[{ ...columns[5], label: durationLabel }]} label="Flights">
        {null}
      </Table>
    );
    expect(screen.getByRole("columnheader")).toHaveTextContent(label);
    expect(durationLabel).toBe(label);
  });

  it("contains long aircraft and trip names and keeps duration aligned and nowrap", () => {
    const aircraft = "Boeing 777-300ER with a very long aircraft description";
    const trip = {
      id: "trip",
      name: "A very long trip across several continents",
      color: "#123456",
    } as Trip;
    render(
      <MemoryRouter>
        <FlightRow
          flight={{ id: "flight", aircraft } as Flight}
          trip={trip}
          columns={columns.filter(({ key }) => ["duration", "aircraft", "trip"].includes(key))}
          cells={{ duration: "12 h 51 min", aircraft, flightNumber: "", price: "" }}
          durationText="12 h 51 min"
          language="de"
          onOpen={() => {}}
          actions={null}
        />
      </MemoryRouter>
    );
    expect(
      screen.getByText("12 h 51 min", { selector: '[data-narrow="hide"]' }).closest('[role="cell"]')
    ).toHaveStyle({ whiteSpace: "nowrap", textAlign: "right", fontVariantNumeric: "tabular-nums" });
    expect(screen.getByTitle(aircraft)).toHaveClass("truncate", "block");
    expect(screen.getByTitle(aircraft).closest('[role="cell"]')).toHaveStyle({
      whiteSpace: "nowrap",
      textAlign: "left",
      fontVariantNumeric: "tabular-nums",
    });
    expect(screen.getByRole("link", { name: trip.name })).toHaveAttribute("title", trip.name);
    expect(screen.getByRole("link", { name: trip.name })).toHaveClass("max-w-full");
    expect(screen.getByText(trip.name)).toHaveClass("truncate");
    expect(screen.getByText(trip.name).parentElement).toHaveClass("max-w-full", "min-w-0");
  });
});
