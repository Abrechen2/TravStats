import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FerryFormModal } from "../FerryFormModal";
import type { FerryJourney } from "../../../types/ferry";
import { usePageErrorStore } from "../../../store/pageErrorStore";
const mocks = vi.hoisted(() => ({
  save: vi.fn(),
  trips: vi.fn(),
  t: (s: string) => s,
  seaRoute: "unchanged" as string,
  suggestions: vi.fn(),
}));
vi.mock("../../../lib/api/entrySuggestions", async (original) => ({
  ...(await original<typeof import("../../../lib/api/entrySuggestions")>()),
  entrySuggestionsApi: { ferry: (...a: unknown[]) => mocks.suggestions(...a) },
}));
vi.mock("../../../lib/api/ferry", () => ({
  ferryApi: {
    saveReported: (...args: unknown[]) =>
      Promise.resolve(mocks.save(...args)).then((ride) => ({ ride, seaRoute: mocks.seaRoute })),
  },
}));
vi.mock("../../../lib/api", () => ({
  tripsApi: { getAll: mocks.trips },
  companionsApi: { list: () => Promise.resolve([]) },
}));
vi.mock("../../../hooks/useTagSuggestions", () => ({ useTagSuggestions: () => [] }));
vi.mock("../../../hooks/useTranslation", () => ({ useTranslation: () => ({ t: mocks.t }) }));
vi.mock("../../ui/Dialog", () => ({
  default: ({
    children,
    footer,
    dirty,
  }: {
    dirty?: boolean;
    children: React.ReactNode;
    footer: (close: () => void) => React.ReactNode;
  }) => (
    <div data-testid="modal" data-dirty={String(!!dirty)}>
      {children}
      {footer(() => {})}
    </div>
  ),
}));
vi.mock("../FerryStationField", () => ({
  EMPTY_TERMINAL: { name: "", address: "", lat: null, lon: null, country: null },
  FerryStationField: () => <div />,
}));
const ride = {
  id: "ferry-id",
  depStationName: "Bari",
  arrStationName: "Dubrovnik",
  depLat: 41.13,
  depLon: 16.86,
  arrLat: 42.65,
  arrLon: 18.09,
  depCountry: "IT",
  arrCountry: "HR",
  depTimezone: "Europe/Rome",
  arrTimezone: "Europe/Zagreb",
  departureTime: "2026-10-20T18:00:00.000Z",
  arrivalTime: "2026-10-21T05:00:00.000Z",
  companions: ["Alex"],
  currency: "EUR",
  vehicleType: "motorhome",
  vehicleLengthM: 7.4,
  vehicleWidthM: 2.3,
  vehicleHeightM: 3.1,
  passengerCount: 2,
  cabinType: "Cabin",
  status: "scheduled",
  notes: "",
  tripId: null,
} as FerryJourney;
beforeEach(() => {
  mocks.trips.mockResolvedValue([]);
  mocks.save.mockReset();
  mocks.seaRoute = "unchanged";
  mocks.suggestions.mockReset();
  mocks.suggestions.mockResolvedValue({
    operators: [],
    vessels: [],
    fareClasses: [],
    cabinTypes: [],
    terminals: [],
  });
  usePageErrorStore.getState().clear();
});
describe("Ferry editor", () => {
  it("does not send an unchanged sea estimate back as a typed distance", async () => {
    const routed = {
      ...ride,
      distanceKm: 201.4,
      distanceSource: "sea_route" as const,
      geometrySource: "sea_route" as const,
    };
    mocks.save.mockResolvedValue(routed);
    render(<FerryFormModal journey={routed} onClose={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("ferry:notes"), { target: { value: "Changed note" } });
    fireEvent.click(screen.getByRole("button", { name: "ferry:save" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalled());
    // null = "no typed distance": the server keeps the stored sea-route length.
    expect(mocks.save.mock.calls[0][1].distanceKm).toBeNull();
  });
  it("saves vehicle and cabin details while leaving unchanged clocks and ports untouched", async () => {
    mocks.save.mockResolvedValue(ride);
    const onSaved = vi.fn();
    render(<FerryFormModal journey={ride} onClose={vi.fn()} onSaved={onSaved} />);
    fireEvent.change(screen.getByLabelText("ferry:notes"), { target: { value: "Ticket checked" } });
    fireEvent.click(screen.getByRole("button", { name: "ferry:save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    const input = mocks.save.mock.calls[0][1];
    expect(input).toMatchObject({
      vehicleLengthM: 7.4,
      vehicleWidthM: 2.3,
      vehicleHeightM: 3.1,
      passengerCount: 2,
      cabinType: "Cabin",
      companions: ["Alex"],
      notes: "Ticket checked",
    });
    expect(input).not.toHaveProperty("departureLocal");
    expect(input).not.toHaveProperty("departureStation");
  });
  it("warns when the chosen trip lies far from the crossing, and only then (forgejo#469)", async () => {
    mocks.trips.mockResolvedValue([
      { id: "near", name: "Adriatic", startDate: "2026-10-18", endDate: "2026-10-25" },
      { id: "far", name: "Wrong year", startDate: "2006-10-18", endDate: "2006-10-25" },
    ]);
    render(<FerryFormModal journey={ride} onClose={vi.fn()} onSaved={vi.fn()} />);
    const picker = (await screen.findByRole("option", { name: "Wrong year" })).closest("select")!;
    fireEvent.change(picker, { target: { value: "near" } });
    expect(screen.queryByTestId("trip-distance-note")).toBeNull();
    fireEvent.change(picker, { target: { value: "far" } });
    expect(screen.getByTestId("trip-distance-note")).toBeInTheDocument();
  });
  // forgejo#396: companions were a comma-separated text box and tags had no input at all.
  it("edits companions through the picker and tags through the tag input, keeping the stored ones", async () => {
    mocks.save.mockResolvedValue(ride);
    const withTags = { ...ride, tags: ["harbour"], companions: ["Alex, Jr."] } as FerryJourney;
    render(<FerryFormModal journey={withTags} onClose={vi.fn()} onSaved={vi.fn()} />);
    // A stored name containing a comma is one chip, not two.
    expect(screen.getByText("Alex, Jr.")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("picker.label"), { target: { value: "Sam" } });
    fireEvent.keyDown(screen.getByLabelText("picker.label"), { key: "Enter" });
    const tagBox = screen.getByLabelText("ferry:tags");
    fireEvent.change(tagBox, { target: { value: "night" } });
    fireEvent.keyDown(tagBox, { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "ferry:save" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalled());
    expect(mocks.save.mock.calls[0][1]).toMatchObject({
      companions: ["Alex, Jr.", "Sam"],
      tags: ["harbour", "night"],
    });
  });
  it("treats a changed companion list as an unsaved edit", async () => {
    await act(async () => {
      render(<FerryFormModal journey={ride} onClose={vi.fn()} onSaved={vi.fn()} />);
    });
    expect(screen.getByTestId("modal").dataset.dirty).toBe("false");
    fireEvent.change(screen.getByLabelText("picker.label"), { target: { value: "Sam" } });
    fireEvent.keyDown(screen.getByLabelText("picker.label"), { key: "Enter" });
    expect(screen.getByTestId("modal").dataset.dirty).toBe("true");
  });
  it("has no MMSI field and never sends one: the server resolves the ship from its name", async () => {
    // Owner, 2026-11-22: nobody knows their ship's MMSI.
    mocks.save.mockResolvedValue(ride);
    const onSaved = vi.fn();
    const withMmsi = { ...ride, vesselMmsi: "265177000" } as FerryJourney;
    render(<FerryFormModal journey={withMmsi} onClose={vi.fn()} onSaved={onSaved} />);
    expect(screen.queryByLabelText("ferry:vesselMmsi")).toBeNull();
    expect(screen.getByLabelText("ferry:vesselName")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("ferry:notes"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "ferry:save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(mocks.save.mock.calls[0][1]).not.toHaveProperty("vesselMmsi");
  });
  // forgejo#393: fareClass was stored and sent by imports, but the form had no input for it.
  it("lets the fare class be typed, kept and cleared", async () => {
    mocks.save.mockResolvedValue(ride);
    const onSaved = vi.fn();
    const withFare = { ...ride, fareClass: "Flex" } as FerryJourney;
    render(<FerryFormModal journey={withFare} onClose={vi.fn()} onSaved={onSaved} />);
    const input = screen.getByLabelText("ferry:fareClass") as HTMLInputElement;
    expect(input.value).toBe("Flex");
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "ferry:save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(mocks.save.mock.calls[0][1].fareClass).toBeNull();
  });
  it("does not save a computed distance back as one the user typed", async () => {
    // An edit used to prefill the great-circle figure and send it back, which the
    // backend stores as distanceSource "user" — freezing a distance nobody typed.
    mocks.save.mockResolvedValue(ride);
    const computed = { ...ride, distanceKm: 512, distanceSource: "great_circle" } as FerryJourney;
    render(<FerryFormModal journey={computed} onClose={vi.fn()} onSaved={vi.fn()} />);
    expect(screen.getByLabelText("ferry:distanceKm")).toHaveValue("");
    fireEvent.change(screen.getByLabelText("ferry:notes"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "ferry:save" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalled());
    expect(mocks.save.mock.calls[0][1].distanceKm).toBeNull();
  });
  it("keeps a distance the user typed", async () => {
    mocks.save.mockResolvedValue(ride);
    const typed = { ...ride, distanceKm: 333, distanceSource: "user" } as FerryJourney;
    render(<FerryFormModal journey={typed} onClose={vi.fn()} onSaved={vi.fn()} />);
    fireEvent.change(screen.getByLabelText("ferry:notes"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "ferry:save" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalled());
    expect(mocks.save.mock.calls[0][1].distanceKm).toBe(333);
  });
  it("keeps the form open and explains a failed save", async () => {
    mocks.save.mockRejectedValue(new Error("offline"));
    const onSaved = vi.fn();
    render(<FerryFormModal journey={ride} onClose={vi.fn()} onSaved={onSaved} />);
    fireEvent.click(screen.getByRole("button", { name: "ferry:save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("ferry:saveError");
    expect(onSaved).not.toHaveBeenCalled();
  });
  it.each([
    [
      "a DST-gap time",
      { response: { status: 400, data: { code: "LOCAL_TIME_NONEXISTENT" } } },
      "common:saveErrors.localTimeNonexistent",
    ],
    [
      "a linked roadtrip leg (409)",
      { response: { status: 409, data: { error: "Unlink the roadtrip leg" } } },
      "ferry:legLinkedError",
    ],
    [
      "a version conflict",
      { response: { status: 409, data: { code: "VERSION_CONFLICT" } } },
      "ferry:versionConflict",
    ],
  ])(
    "names the real reason for %s instead of one generic message (forgejo#376)",
    async (_n, err, key) => {
      mocks.save.mockRejectedValue(err);
      render(<FerryFormModal journey={ride} onClose={vi.fn()} onSaved={vi.fn()} />);
      fireEvent.click(screen.getByRole("button", { name: "ferry:save" }));
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(key);
      expect(alert).not.toHaveTextContent("ferry:saveError");
    }
  );
  // `Number("39,90")` is NaN, which JSON sends as null: a German price, length
  // or distance was silently cleared on save.
  it.each([
    ["39,90", 39.9],
    ["1.500,00", 1500],
    ["39.90", 39.9],
  ])("sends a price typed as %s as %s", async (raw, expected) => {
    mocks.save.mockResolvedValue(ride);
    render(<FerryFormModal journey={ride} onClose={vi.fn()} onSaved={vi.fn()} />);
    const price = screen.getByLabelText("ferry:price");
    expect(price).toHaveAttribute("inputmode", "decimal");
    fireEvent.change(price, { target: { value: raw } });
    fireEvent.change(screen.getByLabelText("ferry:vehicleLengthM"), { target: { value: "7,45" } });
    fireEvent.click(screen.getByRole("button", { name: "ferry:save" }));
    await waitFor(() => expect(mocks.save).toHaveBeenCalled());
    expect(mocks.save.mock.calls[0][1]).toMatchObject({ price: expected, vehicleLengthM: 7.45 });
  });
  it.each(["abc", "39,9,0", "-1"])(
    "refuses a price typed as %s instead of clearing it",
    async (raw) => {
      render(<FerryFormModal journey={ride} onClose={vi.fn()} onSaved={vi.fn()} />);
      fireEvent.change(screen.getByLabelText("ferry:price"), { target: { value: raw } });
      fireEvent.click(screen.getByRole("button", { name: "ferry:save" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("ferry:invalidNumber");
      expect(mocks.save).not.toHaveBeenCalled();
    }
  );
  it("says so when the crossing was saved but its sea route failed (Codex review)", async () => {
    mocks.save.mockResolvedValue(ride);
    mocks.seaRoute = "failed";
    const onSaved = vi.fn();
    render(<FerryFormModal journey={ride} onClose={vi.fn()} onSaved={onSaved} />);
    fireEvent.change(screen.getByLabelText("ferry:notes"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "ferry:save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(ride));
    expect(usePageErrorStore.getState().errors.map((x) => [x.tone, x.message])).toEqual([
      ["warning", "ferry:routing.autoFailed"],
    ]);
  });

  it("stays quiet when there was simply no sea way", async () => {
    mocks.save.mockResolvedValue(ride);
    mocks.seaRoute = "straight";
    const onSaved = vi.fn();
    render(<FerryFormModal journey={ride} onClose={vi.fn()} onSaved={onSaved} />);
    fireEvent.change(screen.getByLabelText("ferry:notes"), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: "ferry:save" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(usePageErrorStore.getState().errors).toEqual([]);
  });
});

describe("Ferry editor — suggestions from earlier crossings (forgejo#405)", () => {
  it("offers the operators and vessels of the user's crossings and a click fills the field", async () => {
    mocks.suggestions.mockResolvedValue({
      operators: ["Color Line"],
      vessels: ["Color Magic"],
      fareClasses: [],
      cabinTypes: [],
      terminals: [],
    });
    render(<FerryFormModal journey={null} onClose={() => {}} onSaved={() => {}} />);
    const chips = await screen.findAllByRole("button", { name: "common:suggestionChip" });
    expect(chips.map((c) => c.textContent).sort()).toEqual(["Color Line", "Color Magic"]);
    fireEvent.click(chips.find((c) => c.textContent === "Color Line")!);
    expect((screen.getByLabelText("ferry:operator") as HTMLInputElement).value).toBe("Color Line");
  });

  it("says so when the suggestions could not be loaded, instead of showing no chips silently", async () => {
    mocks.suggestions.mockRejectedValue(new Error("503"));
    render(<FerryFormModal journey={null} onClose={() => {}} onSaved={() => {}} />);
    expect(await screen.findByTestId("ferry-suggestions-failed")).toHaveTextContent(
      "common:suggestionsFailed"
    );
  });
});
