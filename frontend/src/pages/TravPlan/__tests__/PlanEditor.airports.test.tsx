import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import PlanEditor from "../PlanEditor";
import { editors, newEntry } from "../editorModel";
import { PlanHandover } from "../PlanHandover";
import { planFixture } from "./planFixture";

const search = vi.hoisted(() => vi.fn());
vi.mock("../../../lib/api/airports", () => ({ airportsApi: { search } }));
vi.mock("../../../hooks/useTranslation", () => ({
  useTranslation: () => ({ t: (k: string) => k }),
}));
vi.mock("../ActualRecordPicker", () => ({ ActualRecordPicker: () => null }));
const booking = {
  ...newEntry("bookings", null, "EUR", "2026-01-01"),
  id: "flight-one",
  title: "Westbound",
  kind: "flight",
  originPlace: "Frankfurt",
  place: "Lissabon",
  details: { flightNumber: "AB123" },
};
function open(options: { added?: boolean; review?: boolean } = { review: true }) {
  const save = vi.fn().mockResolvedValue(true);
  render(
    <PlanEditor
      editor={{
        collection: "bookings",
        fields: editors.bookings,
        title: "Flight",
        value: booking,
        ...options,
      }}
      busy={false}
      onClose={vi.fn()}
      onSave={save}
    />
  );
  return save;
}
describe("flight airport codes", () => {
  it("offers known IATA airports, copies local zones and preserves other details", async () => {
    search.mockImplementation(async (q: string) =>
      q === "Frankfurt"
        ? [{ iata: "FRA", name: "Frankfurt", timezone: "Europe/Berlin" }]
        : [{ iata: "LIS", name: "Lisbon", timezone: "Europe/Lisbon" }]
    );
    const save = open();
    await userEvent.click(screen.getByRole("checkbox", { name: "review.confirm" }));
    expect(screen.getByRole("button", { name: "save" })).toBeDisabled();
    await userEvent.click(screen.getByRole("combobox", { name: "airport.from" }));
    await userEvent.click(await screen.findByRole("button", { name: /FRA/ }));
    await userEvent.click(screen.getByRole("combobox", { name: "airport.to" }));
    await userEvent.click(await screen.findByRole("button", { name: /LIS/ }));
    expect(screen.getByRole("combobox", { name: "airport.from" })).toHaveValue("FRA");
    expect(screen.getByRole("combobox", { name: "airport.to" })).toHaveValue("LIS");
    expect(screen.getByRole("button", { name: "save" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "save" }));
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        originPlace: "FRA",
        place: "LIS",
        timezone: "Europe/Berlin",
        arrivalTimezone: "Europe/Lisbon",
        details: expect.objectContaining({ flightNumber: "AB123" }),
      })
    );
  });
  it("keeps the query and offers retry on lookup failure", async () => {
    search.mockRejectedValue(new Error("offline"));
    open();
    const from = screen.getByRole("combobox", { name: "airport.from" });
    await userEvent.click(from);
    await screen.findByText("common:ui.picker.retry");
    search.mockResolvedValue([{ iata: "FRA", name: "Frankfurt" }]);
    await userEvent.click(await screen.findByText("common:ui.picker.retry"));
    expect(await screen.findByRole("button", { name: /FRA/ })).toBeInTheDocument();
    expect(from).toHaveValue("Frankfurt");
  });
  it("saves a stored booking whose airports are untouched and have no code", async () => {
    const save = open({});
    await userEvent.click(screen.getByRole("button", { name: "save" }));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ originPlace: "Frankfurt" }));
  });
  it("still asks for both codes on a new booking", () => {
    open({ added: true });
    expect(screen.getByRole("button", { name: "save" })).toBeDisabled();
  });
  it("points back to the exact incomplete booking before confirmation", async () => {
    const plan = planFixture();
    plan.state.bookings = [booking] as unknown as typeof plan.state.bookings;
    plan.state.items = [
      {
        id: "f",
        title: "Flight",
        kind: "flight",
        day: "2026-01-01",
        execution: "unconfirmed",
        bookingId: booking.id,
      },
    ] as typeof plan.state.items;
    const edit = vi.fn();
    render(
      <MemoryRouter>
        <PlanHandover plan={plan} busy={false} mutate={vi.fn()} edit={edit} />
      </MemoryRouter>
    );
    expect(screen.queryByText("confirmVisit")).toBeNull();
    await userEvent.click(screen.getByText("airport.fix"));
    expect(edit).toHaveBeenCalledWith("bookings", booking, { review: true });
  });
});
