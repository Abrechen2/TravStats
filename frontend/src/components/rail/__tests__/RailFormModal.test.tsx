import { describe, expect, it, beforeEach, vi } from "vitest";
import { render, screen, waitFor, fireEvent, within } from "@testing-library/react";

vi.mock("../../../hooks/useTranslation", () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: "de" }, ready: true }),
}));
vi.mock("../../../lib/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));
vi.mock("../../../hooks/useRecentCurrencies", () => ({ useRecentCurrencies: () => [] }));
vi.mock("../../CompanionPicker", () => ({ default: () => null }));
// The geocoder field stands in as one button per station that "picks" a hit.
vi.mock("../../location/LocationInput", () => ({
  LocationInput: ({
    label,
    onChange,
  }: {
    label: string;
    onChange: (s: { lat: number; lon: number; name?: string; countryCode?: string }) => void;
  }) => (
    <button
      type="button"
      onClick={() =>
        onChange(
          label === "rail:form.departureStation"
            ? { lat: 50.1071, lon: 8.6632, name: "Frankfurt (Main) Hbf", countryCode: "de" }
            : { lat: 48.8768, lon: 2.3591, name: "Paris Est", countryCode: "fr" }
        )
      }
    >
      pick {label}
    </button>
  ),
}));

const getAllTrips = vi.fn();
vi.mock("../../../lib/api", () => ({
  tripsApi: { getAll: (...a: unknown[]) => getAllTrips(...a) },
}));
const create = vi.fn();
const update = vi.fn();
const searchStations = vi.fn();
const lookup = vi.fn();
const lookupProviders = vi.fn();
// No chips in these tests; the chips have their own file.
const entrySuggestions = vi.fn(() =>
  Promise.resolve({ trains: [], operators: [], travelClass: null, coaches: [], seats: [] })
);
vi.mock("../../../lib/api/rail", () => ({
  railApi: {
    get: (id: string) => Promise.resolve({ id, viaStops: [] }),
    entrySuggestions: (...a: unknown[]) => entrySuggestions(...(a as [])),
    create: (...a: unknown[]) => create(...a),
    update: (...a: unknown[]) => update(...a),
    searchStations: (...a: unknown[]) => searchStations(...a),
    lookup: (...a: unknown[]) => lookup(...a),
    lookupProviders: (...a: unknown[]) => lookupProviders(...a),
  },
}));

import { RailFormModal } from "../RailFormModal";
import { useToastStore } from "../../../store/toastStore";
import { makeRailJourney } from "./railJourneyFixture";
import { allNamed, findNamed, getNamed } from "../../../__tests__/helpers/namedElement";

/** The departure time's label ends in the required mark (forgejo#245). */
const DEPARTURE_TIME = /^rail:form\.departureTime\s*\*?$/;

function saveButton(): HTMLElement {
  return getNamed("button", "rail:form.save");
}

/** Both station fields switched from the catalogue to the geocoder, then picked. */
function pickBothViaGeocoder(): void {
  for (const b of allNamed("button", "rail:station.useGeocoder")) {
    fireEvent.click(b);
  }
  fireEvent.click(screen.getByText("pick rail:form.departureStation"));
  fireEvent.click(screen.getByText("pick rail:form.arrivalStation"));
}

/**
 * Waits for the trip list to arrive in the trip select. Scoped to that select
 * on purpose: the form also holds the currency select with ~160 options, and a
 * document-wide `findByRole("option", { name })` computes the accessible name
 * and visibility of every one of them on each poll — about a second per try
 * locally, enough to run a test past its 5 s budget on a loaded CI runner.
 */
async function tripsLoaded(name = "Paris weekend"): Promise<void> {
  await waitFor(() =>
    within(screen.getByLabelText("rail:form.trip")).getByRole("option", { name })
  );
}

/** The two "only the date is known" checkboxes: departure first, arrival second. */
function dayOnlyBoxes(): HTMLElement[] {
  return screen.getAllByRole("checkbox", { name: /: rail:form\.dayOnly$/ });
}

describe("RailFormModal", () => {
  beforeEach(() => {
    create.mockReset();
    update.mockReset();
    getAllTrips.mockReset();
    getAllTrips.mockResolvedValue([{ id: "t1", name: "Paris weekend" }]);
    searchStations.mockReset();
    lookup.mockReset();
    lookupProviders.mockReset();
    lookupProviders.mockResolvedValue({
      transitous: true,
      dbRest: true,
      transitousSourcesUrl: "https://transitous.org/sources/",
    });
  });

  it("will not save until both stations have a position and the train has a departure", async () => {
    render(<RailFormModal journey={null} onClose={vi.fn()} onSaved={vi.fn()} />);
    await waitFor(() => expect(getAllTrips).toHaveBeenCalled());
    expect(saveButton()).toBeDisabled();
    expect(screen.getByText("rail:form.stationMissing")).toBeInTheDocument();

    pickBothViaGeocoder();
    expect(screen.queryByText("rail:form.stationMissing")).toBeNull();
    expect(saveButton()).toBeDisabled();

    fireEvent.change(screen.getByLabelText(DEPARTURE_TIME), {
      target: { value: "2026-07-01T08:15" },
    });
    expect(saveButton()).not.toBeDisabled();
  });

  it("sends the station's wall clock, the picked stations and the trip", async () => {
    const saved = { id: "new" };
    create.mockResolvedValue({ journey: saved, geometry: null });
    const onSaved = vi.fn();
    render(<RailFormModal journey={null} onClose={vi.fn()} onSaved={onSaved} />);
    await tripsLoaded();

    pickBothViaGeocoder();
    fireEvent.change(screen.getByLabelText(DEPARTURE_TIME), {
      target: { value: "2026-07-01T08:15" },
    });
    fireEvent.change(screen.getByLabelText("rail:form.category"), { target: { value: "ICE" } });
    fireEvent.change(screen.getByLabelText("rail:form.trip"), { target: { value: "t1" } });
    fireEvent.click(saveButton());

    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(saved));
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        trainCategory: "ICE",
        departureLocal: "2026-07-01T08:15",
        arrivalLocal: null,
        departureStation: {
          stationId: null,
          code: null,
          name: "Frankfurt (Main) Hbf",
          lat: 50.1071,
          lon: 8.6632,
          country: "DE",
        },
        arrivalStation: {
          stationId: null,
          code: null,
          name: "Paris Est",
          lat: 48.8768,
          lon: 2.3591,
          country: "FR",
        },
        tripId: "t1",
        status: "scheduled",
        lookup: null,
      })
    );
  });

  // As for flights, cruises and stays: the one trip whose dates hold the
  // departure day is picked for a new ride, and a pick by hand ends that.
  it("files a new ride under the one trip its departure day falls in", async () => {
    getAllTrips.mockResolvedValue([
      { id: "t1", name: "Paris weekend", startDate: "2026-07-01", endDate: "2026-07-03" },
      { id: "t2", name: "Später", startDate: "2026-08-01", endDate: "2026-08-05" },
    ]);
    render(<RailFormModal journey={null} onClose={vi.fn()} onSaved={vi.fn()} />);
    await tripsLoaded();
    const trip = screen.getByLabelText("rail:form.trip") as HTMLSelectElement;
    expect(trip.value).toBe("");

    fireEvent.change(screen.getByLabelText(DEPARTURE_TIME), {
      target: { value: "2026-07-02T08:15" },
    });
    await waitFor(() => expect(trip.value).toBe("t1"));

    fireEvent.change(trip, { target: { value: "" } });
    fireEvent.change(screen.getByLabelText(DEPARTURE_TIME), {
      target: { value: "2026-08-02T08:15" },
    });
    expect(trip.value).toBe("");
  });

  // Review 2026-09-26, finding 5: the English prose of the server ended up
  // in the German form. The form reads the code and puts it by the field.
  it("puts a refused arrival beside the arrival field, in the reader's words", async () => {
    create.mockRejectedValue({
      response: {
        data: {
          error: "arrival must not precede departure",
          code: "RAIL_ARRIVAL_BEFORE_DEPARTURE",
          field: "arrivalLocal",
        },
      },
    });
    const onSaved = vi.fn();
    render(<RailFormModal journey={null} onClose={vi.fn()} onSaved={onSaved} />);
    pickBothViaGeocoder();
    fireEvent.change(screen.getByLabelText(DEPARTURE_TIME), {
      target: { value: "2026-07-01T08:15" },
    });
    fireEvent.click(saveButton());
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("rail:form.errors.arrivalBeforeDeparture");
    expect(alert).not.toHaveTextContent("arrival must not precede departure");
    expect(alert.id).toBe("rail-arrivalLocal-error");
    expect(screen.getByLabelText("rail:form.arrivalTime")).toHaveAttribute("aria-invalid", "true");
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("never shows a refusal's raw prose, even without a code", async () => {
    create.mockRejectedValue({ response: { data: { error: '[{"code":"invalid_type"}]' } } });
    render(<RailFormModal journey={null} onClose={vi.fn()} onSaved={vi.fn()} />);
    pickBothViaGeocoder();
    fireEvent.change(screen.getByLabelText(DEPARTURE_TIME), {
      target: { value: "2026-07-01T08:15" },
    });
    fireEvent.click(saveButton());
    expect(await screen.findByRole("alert")).toHaveTextContent("rail:form.saveError");
  });

  it("sends a catalogue pick with its id and code, and a looked-up train with its match", async () => {
    searchStations.mockResolvedValue([
      {
        id: 7604,
        name: "Frankfurt (Main) Hbf",
        uic: "8011068",
        dbId: "8000105",
        lat: 50.107149,
        lon: 8.663785,
        country: "DE",
        timezone: "Europe/Berlin",
      },
    ]);
    lookup.mockResolvedValue({
      match: {
        provider: "transitous",
        ref: "trip-696",
        operator: "DB Fernverkehr AG",
        trainCategory: "ICE",
        trainNumber: "696",
        boardingIndex: 0,
        hasGeometry: true,
        stops: [
          {
            name: "Frankfurt (Main) Hauptbahnhof",
            lat: 50.107149,
            lon: 8.663785,
            stationId: 7604,
            code: "8011068",
            country: "DE",
            arrivalLocal: null,
            departureLocal: "2026-09-26T06:15",
          },
          {
            name: "Berlin Gesundbrunnen",
            lat: 52.5486,
            lon: 13.3884,
            stationId: 10112,
            code: "8011102",
            country: "DE",
            arrivalLocal: "2026-09-26T10:43",
            departureLocal: null,
          },
        ],
      },
      attempts: [{ provider: "transitous", outcome: "matched" }],
    });
    create.mockResolvedValue({ journey: { id: "new" }, geometry: null });
    render(<RailFormModal journey={null} onClose={vi.fn()} onSaved={vi.fn()} />);

    // The station search, not the transit-mode select that is a combobox too.
    const [depSearch] = screen.getAllByRole("combobox").filter((el) => el.tagName === "INPUT");
    fireEvent.change(depSearch, { target: { value: "frankfurt hbf" } });
    // Scoped to the picker: its search answers after a 250 ms debounce, and a
    // document-wide role query over this form is slow enough under load to use
    // up findBy's one-second window in two or three polls.
    fireEvent.click(
      await within(depSearch.parentElement as HTMLElement).findByRole("button", {
        name: /Frankfurt \(Main\) Hbf/,
      })
    );
    expect(screen.getByText("rail:station.picked")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("rail:form.number"), { target: { value: "ICE 696" } });
    fireEvent.change(screen.getByLabelText("rail:lookup.date"), {
      target: { value: "2026-09-26" },
    });
    fireEvent.click(getNamed("button", "rail:lookup.run"));
    await waitFor(() =>
      expect(lookup).toHaveBeenCalledWith({
        trainNumber: "ICE 696",
        date: "2026-09-26",
        fromStationId: 7604,
      })
    );
    fireEvent.click(await findNamed("button", "rail:lookup.apply"));
    fireEvent.click(saveButton());

    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0]).toMatchObject({
      operator: "DB Fernverkehr AG",
      trainCategory: "ICE",
      trainNumber: "696",
      departureLocal: "2026-09-26T06:15",
      arrivalLocal: "2026-09-26T10:43",
      departureStation: { stationId: 7604, code: "8011068" },
      arrivalStation: { stationId: 10112, name: "Berlin Gesundbrunnen" },
      lookup: { provider: "transitous", ref: "trip-696" },
    });
  });

  // Acceptance 2026-09-26: "Übernehmen" replaced a typed "ÖBB" with the
  // timetable's "Deutsche Bahn AG". A typed value stays; the panel says so.
  it("keeps a typed operator when a looked-up train is taken over, and says it did", async () => {
    lookup.mockResolvedValue({
      match: {
        provider: "transitous",
        ref: "trip-62",
        operator: "Deutsche Bahn AG",
        trainCategory: "RJX",
        trainNumber: "62",
        boardingIndex: 0,
        hasGeometry: false,
        stops: [
          {
            name: "Frankfurt (Main) Hbf",
            lat: 50.1071,
            lon: 8.6632,
            stationId: null,
            code: null,
            country: "DE",
            arrivalLocal: null,
            departureLocal: "2026-09-26T09:13",
          },
          {
            // The arrival the form already holds: a train that ends elsewhere
            // is a change of trains, and the panel offers "apply with change"
            // instead — a different path, tested on its own.
            name: "Paris Est",
            lat: 48.8768,
            lon: 2.3591,
            stationId: null,
            code: null,
            country: "FR",
            arrivalLocal: "2026-09-26T12:58",
            departureLocal: null,
          },
        ],
      },
      attempts: [{ provider: "transitous", outcome: "matched" }],
    });
    create.mockResolvedValue({ journey: { id: "new" }, geometry: null });
    render(<RailFormModal journey={null} onClose={vi.fn()} onSaved={vi.fn()} />);
    const dateField = await screen.findByLabelText("rail:lookup.date");
    pickBothViaGeocoder();
    fireEvent.change(screen.getByLabelText("rail:form.operator"), { target: { value: "ÖBB" } });
    fireEvent.change(screen.getByLabelText("rail:form.number"), { target: { value: "62" } });
    fireEvent.change(dateField, {
      target: { value: "2026-09-26" },
    });
    fireEvent.click(getNamed("button", "rail:lookup.run"));
    fireEvent.click(await findNamed("button", "rail:lookup.apply"));

    expect(screen.getByLabelText("rail:form.operator")).toHaveValue("ÖBB");
    expect(screen.getByLabelText("rail:form.category")).toHaveValue("RJX");
    expect(screen.getByTestId("rail-lookup-kept")).toHaveTextContent("rail:lookup.kept");

    fireEvent.click(saveButton());
    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0]).toMatchObject({ operator: "ÖBB", trainCategory: "RJX" });
  });

  it("saves a leg and moves on to its connection, bound to it on the next save", async () => {
    const first = makeRailJourney({ id: "leg-1", tripId: "t1" });
    const second = makeRailJourney({ id: "leg-2" });
    create
      .mockResolvedValueOnce({ journey: first, geometry: null })
      .mockResolvedValueOnce({ journey: second, geometry: null });
    const onProgress = vi.fn();
    const onSaved = vi.fn();
    render(
      <RailFormModal journey={null} onClose={vi.fn()} onSaved={onSaved} onProgress={onProgress} />
    );
    await tripsLoaded();
    pickBothViaGeocoder();
    fireEvent.change(screen.getByLabelText(DEPARTURE_TIME), {
      target: { value: "2026-07-01T08:15" },
    });
    fireEvent.click(screen.getByTestId("rail-save-and-connect"));

    await waitFor(() => expect(onProgress).toHaveBeenCalledWith(first));
    expect(onSaved).not.toHaveBeenCalled();
    expect(create.mock.calls[0][0]).not.toHaveProperty("connectsFrom");
    // The dialog now holds the next leg, from the previous arrival.
    expect(await screen.findByTestId("rail-connection-banner")).toBeInTheDocument();
    expect(screen.getByLabelText(DEPARTURE_TIME)).toHaveAttribute(
      "data-wire-value",
      "2026-09-26T07:10"
    );

    for (const b of allNamed("button", "rail:station.useGeocoder")) {
      fireEvent.click(b);
    }
    fireEvent.click(screen.getByText("pick rail:form.arrivalStation"));
    fireEvent.click(saveButton());
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(second));
    expect(create.mock.calls[1][0]).toMatchObject({ connectsFrom: "leg-1", tripId: "t1" });
  });

  // Review 2026-09-26, finding 4: a Transitous match saved as a straight line
  // used to toast "saved" and nothing else.
  it("says when the saved ride lost its traced line, and why", async () => {
    useToastStore.getState().clearToasts();
    create.mockResolvedValue({
      journey: { id: "new" },
      geometry: {
        outcome: "straight",
        geometrySource: "straight",
        fallback: "providerUnavailable",
      },
    });
    const onSaved = vi.fn();
    render(<RailFormModal journey={null} onClose={vi.fn()} onSaved={onSaved} />);
    pickBothViaGeocoder();
    fireEvent.change(screen.getByLabelText(DEPARTURE_TIME), {
      target: { value: "2026-07-01T08:15" },
    });
    fireEvent.click(saveButton());
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ id: "new" }));
    expect(useToastStore.getState().toasts).toEqual([
      expect.objectContaining({ type: "warning", message: "rail:geometryNotice.straight" }),
    ]);
  });

  it("says when the line was routed over the tracks because the trace failed", async () => {
    useToastStore.getState().clearToasts();
    create.mockResolvedValue({
      journey: { id: "new" },
      geometry: {
        outcome: "routed",
        geometrySource: "openrailrouting",
        fallback: "providerUnavailable",
      },
    });
    const onSaved = vi.fn();
    render(<RailFormModal journey={null} onClose={vi.fn()} onSaved={onSaved} />);
    pickBothViaGeocoder();
    fireEvent.change(screen.getByLabelText(DEPARTURE_TIME), {
      target: { value: "2026-07-01T08:15" },
    });
    fireEvent.click(saveButton());
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith({ id: "new" }));
    expect(useToastStore.getState().toasts).toEqual([
      expect.objectContaining({ type: "info", message: "rail:geometryNotice.routed" }),
    ]);
  });

  it("warns when the instance's rail router failed and the chord was kept", async () => {
    useToastStore.getState().clearToasts();
    create.mockResolvedValue({
      journey: { id: "new" },
      geometry: {
        outcome: "straight",
        geometrySource: "straight",
        fallback: "railRoutingUnavailable",
      },
    });
    const onSaved = vi.fn();
    render(<RailFormModal journey={null} onClose={vi.fn()} onSaved={onSaved} />);
    pickBothViaGeocoder();
    fireEvent.change(screen.getByLabelText(DEPARTURE_TIME), {
      target: { value: "2026-07-01T08:15" },
    });
    fireEvent.click(saveButton());
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(useToastStore.getState().toasts).toEqual([
      expect.objectContaining({ type: "warning", message: "rail:geometryNotice.straight" }),
    ]);
  });

  it("says nothing extra when no traced line was asked for", async () => {
    useToastStore.getState().clearToasts();
    create.mockResolvedValue({
      journey: { id: "new" },
      geometry: { outcome: "straight", geometrySource: "straight", fallback: null },
    });
    const onSaved = vi.fn();
    render(<RailFormModal journey={null} onClose={vi.fn()} onSaved={onSaved} />);
    pickBothViaGeocoder();
    fireEvent.change(screen.getByLabelText(DEPARTURE_TIME), {
      target: { value: "2026-07-01T08:15" },
    });
    fireEvent.click(saveButton());
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(useToastStore.getState().toasts).toEqual([]);
  });

  // forgejo#202: the delay sat among class/coach/seat with only a placeholder,
  // which vanished — and was cut off — once the field had a value.
  it("labels the arrival delay visibly and keeps it with the times, not the seat", async () => {
    render(<RailFormModal journey={null} onClose={vi.fn()} onSaved={vi.fn()} />);
    await waitFor(() => expect(getAllTrips).toHaveBeenCalled());

    const delay = screen.getByLabelText("rail:form.delay");
    expect(delay).toHaveAttribute("type", "number");
    expect(delay).not.toHaveAttribute("placeholder");
    // A visible label, not just an accessible name: the text is rendered.
    const label = delay.closest("label");
    expect(label).not.toBeNull();
    expect(label).toHaveTextContent("rail:form.delay");

    const seatSection = screen.getByText("rail:form.seat").closest("details");
    const routeSection = screen.getByText("rail:form.route").closest("details");
    expect(seatSection).not.toContainElement(delay);
    expect(routeSection).toContainElement(delay);
    // Next to the arrival it qualifies: both in the same column.
    const arrival = screen.getByLabelText("rail:form.arrivalTime");
    expect(arrival.closest("label")?.parentElement).toBe(label?.parentElement);
  });

  // 2026-10-23: a U-Bahn or tram ride kept from a bahn.de import shows its
  // mode, says it is not counted, and can be put back to a train.
  it("shows a tram ride's mode, says it is not counted, and saves a change of it", async () => {
    const tram = makeRailJourney({ transitMode: "tram" });
    update.mockResolvedValue({ journey: tram, geometry: null });
    render(<RailFormModal journey={tram} onClose={vi.fn()} onSaved={vi.fn()} />);
    await waitFor(() => expect(getAllTrips).toHaveBeenCalled());
    const mode = screen.getByLabelText("rail:transitMode.label");
    expect(mode).toHaveValue("tram");
    expect(mode).toHaveAccessibleDescription("rail:transitMode.notCounted");
    fireEvent.change(mode, { target: { value: "rail" } });
    expect(screen.queryByText("rail:transitMode.notCounted")).toBeNull();
    fireEvent.click(saveButton());
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][1]).toMatchObject({ transitMode: "rail" });
  });

  // forgejo#212: a day-only ride opened as 00:00 and a seat change saved it
  // back as a midnight departure.
  describe("a day-only ride", () => {
    const dayRide = makeRailJourney({
      departureTime: "2026-09-20T22:00:00.000Z",
      arrivalTime: null,
      times: {
        departure: {
          utc: "2026-09-20T22:00:00.000Z",
          zone: "Europe/Berlin",
          offset: "+02:00",
          local: "2026-09-21T00:00:00",
          precision: "day",
        },
        arrival: null,
        actualDeparture: null,
        actualArrival: null,
      },
    });

    it("opens on a date input and saves a seat change without inventing a clock", async () => {
      update.mockResolvedValue({ journey: dayRide, geometry: null });
      render(<RailFormModal journey={dayRide} onClose={vi.fn()} onSaved={vi.fn()} />);
      await waitFor(() => expect(getAllTrips).toHaveBeenCalled());

      const departure = screen.getByLabelText(DEPARTURE_TIME);
      expect(departure).toHaveAttribute("data-field-kind", "date");
      expect(departure).toHaveValue("21.09.2026");
      const [depDayOnly, arrDayOnly] = dayOnlyBoxes();
      expect(depDayOnly).toBeChecked();
      expect(arrDayOnly).not.toBeChecked();
      // A delay needs both clocks; the field says why it is off.
      expect(screen.getByLabelText("rail:form.delay")).toBeDisabled();
      expect(screen.getByLabelText("rail:form.delay")).toHaveAccessibleDescription(
        "rail:form.delayNeedsClock"
      );

      fireEvent.change(screen.getByLabelText("rail:form.seatNumber"), { target: { value: "42" } });
      fireEvent.click(saveButton());

      await waitFor(() => expect(update).toHaveBeenCalled());
      expect(update).toHaveBeenCalledWith(
        "j1",
        expect.objectContaining({
          departureLocal: "2026-09-21",
          arrivalLocal: null,
          delayMinutes: null,
          seat: "42",
        })
      );
    });

    it("leaves the delay editable and sent while only an absent arrival is marked date-only", async () => {
      const clocked = makeRailJourney({ arrivalTime: null });
      update.mockResolvedValue({ journey: clocked, geometry: null });
      render(<RailFormModal journey={clocked} onClose={vi.fn()} onSaved={vi.fn()} />);
      await waitFor(() => expect(getAllTrips).toHaveBeenCalled());

      fireEvent.click(dayOnlyBoxes()[1]);
      const delay = screen.getByLabelText("rail:form.delay");
      expect(delay).toBeEnabled();
      fireEvent.change(delay, { target: { value: "12" } });
      fireEvent.click(saveButton());

      await waitFor(() => expect(update).toHaveBeenCalled());
      expect(update.mock.calls[0][1]).toMatchObject({ arrivalLocal: null, delayMinutes: 12 });
    });

    it("names each checkbox after its own time field", async () => {
      render(<RailFormModal journey={dayRide} onClose={vi.fn()} onSaved={vi.fn()} />);
      await waitFor(() => expect(getAllTrips).toHaveBeenCalled());
      expect(
        screen.getByRole("checkbox", { name: "rail:form.departureTime: rail:form.dayOnly" })
      ).toBeChecked();
      expect(
        screen.getByRole("checkbox", { name: "rail:form.arrivalTime: rail:form.dayOnly" })
      ).not.toBeChecked();
    });

    it("sends a day for an arrival the user marks as date-only", async () => {
      update.mockResolvedValue({ journey: dayRide, geometry: null });
      render(<RailFormModal journey={dayRide} onClose={vi.fn()} onSaved={vi.fn()} />);
      await waitFor(() => expect(getAllTrips).toHaveBeenCalled());

      fireEvent.change(screen.getByLabelText("rail:form.arrivalTime"), {
        target: { value: "2026-09-22T07:30" },
      });
      fireEvent.click(dayOnlyBoxes()[1]);
      const arrival = screen.getByLabelText("rail:form.arrivalTime");
      expect(arrival).toHaveAttribute("data-field-kind", "date");
      expect(arrival).toHaveValue("22.09.2026");

      fireEvent.click(saveButton());
      await waitFor(() => expect(update).toHaveBeenCalled());
      expect(update).toHaveBeenCalledWith(
        "j1",
        expect.objectContaining({ departureLocal: "2026-09-21", arrivalLocal: "2026-09-22" })
      );
    });

    it("gives the day a clock when the user says the time is known, and back", async () => {
      render(<RailFormModal journey={dayRide} onClose={vi.fn()} onSaved={vi.fn()} />);
      await waitFor(() => expect(getAllTrips).toHaveBeenCalled());
      const toggle = dayOnlyBoxes()[0];

      fireEvent.click(toggle);
      const departure = screen.getByLabelText(DEPARTURE_TIME);
      expect(departure).toHaveAttribute("data-field-kind", "datetime-local");
      expect(departure).toHaveAttribute("data-wire-value", "2026-09-21T00:00");

      fireEvent.change(departure, { target: { value: "2026-09-21T08:15" } });
      fireEvent.click(toggle);
      expect(screen.getByLabelText(DEPARTURE_TIME)).toHaveValue("21.09.2026");
    });
  });

  // The server takes a day or a clock per end; one flag for the ride lost the
  // arrival's clock here (or turned its day into a midnight).
  it("keeps a mixed-precision ride's day and clock apart, each end with its own checkbox", async () => {
    const mixed = makeRailJourney({
      departureTime: "2026-09-20T22:00:00.000Z",
      arrivalTime: "2026-09-21T09:20:00.000Z",
      delayMinutes: 3,
      times: {
        departure: {
          utc: "2026-09-20T22:00:00.000Z",
          zone: "Europe/Berlin",
          offset: "+02:00",
          local: "2026-09-21T00:00:00",
          precision: "day",
        },
        arrival: {
          utc: "2026-09-21T09:20:00.000Z",
          zone: "Europe/Berlin",
          offset: "+02:00",
          local: "2026-09-21T11:20:00",
          precision: "minute",
        },
        actualDeparture: null,
        actualArrival: null,
      },
    });
    update.mockResolvedValue({ journey: mixed, geometry: null });
    render(<RailFormModal journey={mixed} onClose={vi.fn()} onSaved={vi.fn()} />);
    await waitFor(() => expect(getAllTrips).toHaveBeenCalled());

    const [depDayOnly, arrDayOnly] = dayOnlyBoxes();
    expect(depDayOnly).toBeChecked();
    expect(arrDayOnly).not.toBeChecked();
    expect(screen.getByLabelText(DEPARTURE_TIME)).toHaveAttribute("data-field-kind", "date");
    const arrival = screen.getByLabelText("rail:form.arrivalTime");
    expect(arrival).toHaveAttribute("data-field-kind", "datetime-local");
    expect(arrival).toHaveAttribute("data-wire-value", "2026-09-21T11:20");

    fireEvent.click(saveButton());
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update).toHaveBeenCalledWith(
      "j1",
      expect.objectContaining({
        departureLocal: "2026-09-21",
        arrivalLocal: "2026-09-21T11:20",
        delayMinutes: null,
      })
    );
  });

  // forgejo#251: the stored occurrence of a repeated autumn hour is part of
  // the ride, not of the wall clock.
  describe("a ride in a repeated hour", () => {
    const laterRide = makeRailJourney({
      departureTime: "2026-10-25T01:30:00.000Z",
      arrivalTime: null,
      times: {
        departure: {
          utc: "2026-10-25T01:30:00.000Z",
          zone: "Europe/Berlin",
          offset: "+01:00",
          local: "2026-10-25T02:30:00",
          precision: "minute",
        },
        arrival: null,
        actualDeparture: null,
        actualArrival: null,
      },
    });
    const laterBox = (): HTMLElement => screen.getByLabelText("common:clockChange.later");

    it("resends the later occurrence when only the seat changes", async () => {
      update.mockResolvedValue({ journey: laterRide, geometry: null });
      render(<RailFormModal journey={laterRide} onClose={vi.fn()} onSaved={vi.fn()} />);
      await waitFor(() => expect(getAllTrips).toHaveBeenCalled());
      expect(laterBox()).toBeChecked();

      fireEvent.change(screen.getByLabelText("rail:form.seatNumber"), { target: { value: "7" } });
      fireEvent.click(saveButton());

      await waitFor(() => expect(update).toHaveBeenCalled());
      expect(update).toHaveBeenCalledWith(
        "j1",
        expect.objectContaining({
          departureLocal: "2026-10-25T02:30",
          departureFold: "later",
          seat: "7",
        })
      );
    });

    it("gives the stored occurrence back when the time is typed back to the one the ride opened with", async () => {
      update.mockResolvedValue({ journey: laterRide, geometry: null });
      render(<RailFormModal journey={laterRide} onClose={vi.fn()} onSaved={vi.fn()} />);
      await waitFor(() => expect(getAllTrips).toHaveBeenCalled());
      const input = screen.getByLabelText(DEPARTURE_TIME);

      fireEvent.change(input, { target: { value: "2026-10-25T02:35" } });
      expect(laterBox()).not.toBeChecked();
      fireEvent.change(input, { target: { value: "2026-10-25T02:30" } });
      expect(laterBox()).toBeChecked();

      fireEvent.click(saveButton());
      await waitFor(() => expect(update).toHaveBeenCalled());
      expect(update.mock.calls[0][1]).toMatchObject({
        departureLocal: "2026-10-25T02:30",
        departureFold: "later",
      });
    });

    it("does not give it back once the station has moved: the occurrence was read at the old place", async () => {
      update.mockResolvedValue({ journey: laterRide, geometry: null });
      render(<RailFormModal journey={laterRide} onClose={vi.fn()} onSaved={vi.fn()} />);
      await waitFor(() => expect(getAllTrips).toHaveBeenCalled());
      fireEvent.click(screen.getByText("pick rail:form.departureStation"));
      const input = screen.getByLabelText(DEPARTURE_TIME);

      fireEvent.change(input, { target: { value: "2026-10-25T02:35" } });
      fireEvent.change(input, { target: { value: "2026-10-25T02:30" } });
      fireEvent.click(saveButton());

      await waitFor(() => expect(update).toHaveBeenCalled());
      expect(update.mock.calls[0][1]).toMatchObject({
        departureLocal: "2026-10-25T02:30",
        departureFold: null,
      });
    });

    it("drops the occurrence when the station is moved", async () => {
      update.mockResolvedValue({ journey: laterRide, geometry: null });
      render(<RailFormModal journey={laterRide} onClose={vi.fn()} onSaved={vi.fn()} />);
      await waitFor(() => expect(getAllTrips).toHaveBeenCalled());
      fireEvent.click(screen.getByText("pick rail:form.departureStation"));
      fireEvent.click(saveButton());

      await waitFor(() => expect(update).toHaveBeenCalled());
      expect(update.mock.calls[0][1]).toMatchObject({
        departureLocal: "2026-10-25T02:30",
        departureFold: null,
      });
    });

    it("drops the occurrence when the day box is ticked on and off", async () => {
      update.mockResolvedValue({ journey: laterRide, geometry: null });
      render(<RailFormModal journey={laterRide} onClose={vi.fn()} onSaved={vi.fn()} />);
      await waitFor(() => expect(getAllTrips).toHaveBeenCalled());
      const box = screen.getByRole("checkbox", {
        name: "rail:form.departureTime: rail:form.dayOnly",
      });
      fireEvent.click(box);
      fireEvent.click(box);
      // The clock comes back as midnight, which is not the repeated hour.
      expect(screen.getByLabelText(DEPARTURE_TIME)).toHaveAttribute(
        "data-wire-value",
        "2026-10-25T00:00"
      );
      fireEvent.click(saveButton());

      await waitFor(() => expect(update).toHaveBeenCalled());
      expect(update.mock.calls[0][1]).toMatchObject({ departureFold: null });
    });

    it("drops the stored occurrence when the time is typed anew, and offers the choice again", async () => {
      update.mockResolvedValue({ journey: laterRide, geometry: null });
      const first = render(
        <RailFormModal journey={laterRide} onClose={vi.fn()} onSaved={vi.fn()} />
      );
      await waitFor(() => expect(getAllTrips).toHaveBeenCalled());

      fireEvent.change(screen.getByLabelText(DEPARTURE_TIME), {
        target: { value: "2026-10-25T02:45" },
      });
      expect(laterBox()).not.toBeChecked();
      fireEvent.click(saveButton());
      await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
      expect(update.mock.calls[0][1]).toMatchObject({
        departureLocal: "2026-10-25T02:45",
        departureFold: null,
      });

      // A saved dialog sends nothing more (forgejo#247, save once); the
      // choice is offered again when the ride is opened anew.
      first.unmount();
      render(<RailFormModal journey={laterRide} onClose={vi.fn()} onSaved={vi.fn()} />);
      await waitFor(() => expect(getAllTrips).toHaveBeenCalledTimes(2));
      fireEvent.change(screen.getByLabelText(DEPARTURE_TIME), {
        target: { value: "2026-10-25T02:45" },
      });
      expect(laterBox()).not.toBeChecked();
      fireEvent.click(laterBox());
      fireEvent.click(saveButton());
      await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
      expect(update.mock.calls[1][1]).toMatchObject({ departureFold: "later" });
    });
  });
});

describe("RailFormModal price", () => {
  // A `type="number"` field emptied "39,90" in a German browser and the model's
  // `Number(...)` turned "1.500,00" into null, so a typed price was silently
  // cleared on save (the bus form's forgejo#295, never carried over to rail).
  beforeEach(() => {
    update.mockReset();
    getAllTrips.mockResolvedValue([]);
    lookupProviders.mockResolvedValue({ transitous: true, dbRest: true });
  });

  it.each([
    ["39,90", 39.9],
    ["1.500,00", 1500],
    ["39.90", 39.9],
    ["", null],
  ])("sends %s as %s", async (raw, expected) => {
    const ride = makeRailJourney();
    update.mockResolvedValue({ journey: ride, geometry: null });
    render(<RailFormModal journey={ride} onClose={vi.fn()} onSaved={vi.fn()} />);
    await waitFor(() => expect(getAllTrips).toHaveBeenCalled());
    const price = screen.getByLabelText("rail:form.price");
    expect(price).toHaveAttribute("type", "text");
    expect(price).toHaveAttribute("inputmode", "decimal");
    fireEvent.change(price, { target: { value: raw } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(update).toHaveBeenCalled());
    expect(update.mock.calls[0][1]).toMatchObject({ price: expected });
  });

  it.each(["invalid", "39,9,0", "-1"])("refuses %s visibly instead of clearing it", async (raw) => {
    const ride = makeRailJourney({ price: 12 });
    render(<RailFormModal journey={ride} onClose={vi.fn()} onSaved={vi.fn()} />);
    await waitFor(() => expect(getAllTrips).toHaveBeenCalled());
    const price = screen.getByLabelText("rail:form.price");
    fireEvent.change(price, { target: { value: raw } });
    fireEvent.click(saveButton());
    expect(await screen.findByText("rail:form.errors.invalidPrice")).toBeVisible();
    expect(update).not.toHaveBeenCalled();
  });
});
