import { randomUUID } from "crypto";
import { emptyState, bookingSchema } from "../schema";
import { applyOperation } from "../operations";
import { deriveBudget } from "../rules";
import { newArrivingFerry } from "../ferryHandover";
import { scheduleRoute } from "../routeSchedule";
import { matchPlaceholders, replacePlaceholder } from "../placeholders";
import type { PlanBooking, PlanPlace, PlanStage, PlanState, PlanStation } from "../types";

const uid = () => randomUUID();
const place = (name: string, lat: number, lon: number): PlanPlace => ({
  name,
  lat,
  lon,
  country: null,
  zone: null,
  ref: null,
});
const station = (title: string, p: PlanPlace, extra: Partial<PlanStation> = {}): PlanStation => ({
  id: uid(),
  title,
  place: p,
  nights: 1,
  pinnedDay: null,
  night: { kind: "spontaneous" },
  note: "",
  ...extra,
});
const stage = (from: string, to: string, extra: Partial<PlanStage> = {}): PlanStage => ({
  id: uid(),
  fromStationId: from,
  toStationId: to,
  mode: "ferry",
  departDay: "2027-05-19",
  departTime: null,
  durationMinutes: null,
  distanceKm: null,
  metricsSource: null,
  fallbackReason: null,
  bookingId: null,
  overnight: false,
  note: "",
  ...extra,
});
const booking = (extra: Record<string, unknown> = {}): PlanBooking =>
  bookingSchema.parse({
    id: uid(),
    kind: "ferry",
    title: "Palermo to Genoa",
    reference: null,
    provider: "",
    day: "2027-05-19",
    endDay: null,
    time: null,
    timezone: null,
    amount: null,
    paid: 0,
    currency: "EUR",
    place: "Genoa",
    originPlace: "Palermo",
    documentIds: [],
    source: "manual",
    details: {},
    ...extra,
  });

const palermo = place("Palermo", 38.12, 13.36);
const genoa = place("Genoa", 44.41, 8.93);
function planWithPlaceholder() {
  const a = station("Palermo", palermo),
    b = station("Genoa", genoa),
    g = stage(a.id, b.id);
  const ph = booking({
    placeholder: true,
    estimate: { amount: 520, currency: "EUR" },
    stageId: g.id,
    title: "Ferry to Genoa",
  });
  const state: PlanState = {
    ...emptyState(),
    shape: "route",
    stations: [a, b],
    stages: [g],
    bookings: [ph],
  };
  return { state, ph, a, b, g };
}

describe("dates following a flexible crossing", () => {
  function itinerary() {
    const { state, a, b, ph, g } = planWithPlaceholder();
    state.startDay = "2027-05-18";
    state.endDay = "2027-05-30";
    b.nights = 0;
    g.departDay = null;
    g.overnight = true;
    g.bookingId = ph.id;
    ph.arrivalDay = "2027-05-20";
    const plan = applyOperation(
      state,
      { type: "upsert", collection: "bookings", value: { ...ph } },
      1
    );
    const visit = {
      ...plan.items[0],
      id: uid(),
      title: "Walk around the port",
      kind: "activity" as const,
      booked: false,
      bookingId: null,
      stationId: b.id,
      day: "2027-05-20",
      duration: 75,
      time: "16:00",
    };
    plan.items.push(visit);
    const nights = (n: number) => ({
      type: "upsert" as const,
      collection: "stations" as const,
      value: { ...a, nights: n },
    });
    return { plan, visit, nights, ph, g, b };
  }

  it("shifts the planned sailing, its generated entry and a zero-night visit with earlier nights", () => {
    const { plan, nights, ph, visit } = itinerary();
    const next = applyOperation(plan, nights(4), 2);
    expect(next.bookings[0]).toMatchObject({
      id: ph.id,
      day: "2027-05-22",
      arrivalDay: "2027-05-23",
      placeholder: true,
    });
    expect(next.items[0]).toMatchObject({ bookingId: ph.id, day: "2027-05-22" });
    expect(next.items[1]).toEqual({ ...visit, day: "2027-05-23" });
    expect(plan.bookings[0].day).toBe("2027-05-19");
    const back = applyOperation(next, nights(1), 3);
    expect(back.items).toEqual(plan.items);
  });

  it("uses the current scheduled departure for matching and differences even on old plans", () => {
    const { plan } = itinerary();
    plan.stations[0].nights = 4;
    const [match] = matchPlaceholders(booking({ day: "2027-05-23" }), plan);
    expect(match.differences).toContainEqual({
      field: "day",
      plan: "2027-05-22",
      booking: "2027-05-23",
      change: "changed",
    });
    expect(matchPlaceholders(booking(), plan)).toEqual([]);
    plan.stations.reverse();
    expect(matchPlaceholders(booking(), plan)).toEqual([]);
  });

  it("moves an arrival stop once when replacing and then writing the same stage, even after a disconnect", () => {
    const { plan, ph, g, visit, b, nights } = itinerary();
    const ticket = booking({ day: "2027-05-23", arrivalDay: "2027-05-24" });
    const next = applyOperation(
      plan,
      {
        type: "batch",
        operations: [
          { type: "move_station", id: b.id, toIndex: 0 },
          { type: "replace_placeholder", placeholderId: ph.id, value: { ...ticket } },
          { type: "upsert", collection: "stages", value: { ...g } },
          { type: "move_station", id: b.id, toIndex: 1 },
        ],
      },
      2
    );
    expect(next.items[1]).toEqual({ ...visit, day: "2027-05-24" });
    const later = applyOperation(next, nights(2), 3);
    expect(later.bookings[0].day).toBe("2027-05-23");
    expect(later.items).toEqual(next.items);
  });

  it("leaves bookings, actual visits, skipped visits and deliberate dates alone across a batch", () => {
    const { plan, visit, nights } = itinerary();
    const reserved = booking({ kind: "activity", day: visit.day });
    plan.bookings.push(reserved);
    plan.items.push(
      { ...visit, id: uid(), execution: "confirmed" },
      { ...visit, id: uid(), execution: "skipped" },
      { ...visit, id: uid(), source: { kind: "visit", id: uid() } },
      { ...visit, id: uid(), booked: true, bookingId: reserved.id },
      { ...visit, id: uid(), day: "2027-05-21" },
      { ...visit, id: uid(), day: null }
    );
    const next = applyOperation(
      plan,
      {
        type: "batch",
        operations: [
          nights(2),
          nights(4),
          { type: "upsert", collection: "items", value: { ...visit, day: "2027-05-25" } },
        ],
      },
      2
    );
    expect(next.items.find((i) => i.id === visit.id)?.day).toBe("2027-05-25");
    expect(next.items[0].day).toBe("2027-05-22");
    for (const item of plan.items.slice(2)) expect(next.items).toContainEqual(item);
  });

  it("preserves a separately dated placeholder and its linked item", () => {
    const { plan, nights } = itinerary();
    plan.bookings[0].day = plan.items[0].day = "2027-05-18";
    const next = applyOperation(plan, nights(4), 2);
    expect(next.bookings).toEqual(plan.bookings);
    expect(next.items[0]).toEqual(plan.items[0]);
  });

  it("does not retime a handed-over station or a visit during a multi-night stay", () => {
    const { plan, b, nights, visit } = itinerary();
    plan.stations[1].nights = 2;
    expect(applyOperation(plan, nights(3), 2).items).toContainEqual(visit);
    plan.stations[1].nights = 0;
    plan.stationLinks = [{ stationId: b.id, tripStopId: uid(), created: [] }];
    expect(applyOperation(plan, nights(3), 2).items).toContainEqual(visit);
  });
});

describe("a motorhome ticket replacing a tentative crossing", () => {
  const rome = "Europe/Rome";
  function planned() {
    const { state, ph, a, b, g } = planWithPlaceholder();
    const document = uid();
    ph.documentIds = [document];
    ph.details = { note: "Camper deck", cabin: "TBD" };
    state.startDay = "2027-05-18";
    a.place = { ...a.place, zone: rome };
    b.place = { ...b.place, zone: rome };
    b.night = { kind: "onboard" };
    const leg: PlanStage = {
      ...g,
      overnight: true,
      bookingId: ph.id,
      departTime: "22:00",
      durationMinutes: 840,
      distanceKm: 700,
      metricsSource: "straight",
      note: "Bring ramps",
    };
    state.stages = [leg];
    state.variants = [{ id: uid(), name: "Alternative", stations: [a, b], stages: [leg] }];
    return { state, ph, leg, document, a, b };
  }
  const dayTicket = () =>
    booking({
      day: "2027-05-20",
      time: "07:00",
      arrivalDay: "2027-05-20",
      arrivalTime: "19:30",
      overnight: true,
      details: { cabin: "12" },
      reference: "T1",
    });

  it("keeps originals, annotations, station and variant links through a stale stage write", () => {
    const { state, ph, leg, document } = planned();
    const original = uid();
    const next = applyOperation(
      state,
      {
        type: "batch",
        operations: [
          {
            type: "replace_placeholder",
            placeholderId: ph.id,
            value: { ...dayTicket(), documentIds: [document, original] },
          },
          { type: "upsert", collection: "stages", value: { ...leg } },
        ],
      },
      3
    );
    expect(next.bookings).toHaveLength(1);
    expect(next.bookings[0]).toMatchObject({
      id: ph.id,
      stageId: leg.id,
      documentIds: [document, original],
      overnight: false,
      details: { note: "Camper deck", cabin: "12", replaced: { estimate: ph.estimate } },
    });
    for (const route of [next, next.variants[0]]) {
      expect(route.stages[0]).toMatchObject({
        id: leg.id,
        bookingId: ph.id,
        departDay: "2027-05-20",
        departTime: "07:00",
        overnight: false,
        durationMinutes: 750,
        distanceKm: 700,
        metricsSource: "straight",
        note: "Bring ramps",
      });
      expect(route.stations[1].night).toEqual({ kind: "spontaneous" });
    }
    expect(scheduleRoute(next).lastDay).toBe("2027-05-21");
    expect(state.stations[1].night.kind).toBe("onboard");
    expect(state.stages[0].overnight).toBe(true);
  });

  it("can turn a day trip into a night crossing and times it across the clock change", () => {
    const { state, ph } = planned();
    const first = replacePlaceholder(state, ph.id, dayTicket(), null);
    const next = applyOperation(
      first,
      {
        type: "upsert",
        collection: "bookings",
        value: {
          ...first.bookings[0],
          day: "2027-10-30",
          time: "21:00",
          arrivalDay: "2027-10-31",
          arrivalTime: "07:00",
        },
      },
      4
    );
    expect(next.stages[0]).toMatchObject({ overnight: true, durationMinutes: 660 });
    expect(scheduleRoute(next).stations[1].arriveDay).toBe("2027-10-31");
    expect(next.stations[1].night.kind).toBe("spontaneous");
  });

  it("keeps a planned night when arrival remains unknown and discards an outdated day duration", () => {
    const { state, ph } = planned();
    expect(replacePlaceholder(state, ph.id, booking(), null).stages[0].overnight).toBe(true);
    const changed = replacePlaceholder(state, ph.id, { ...dayTicket(), arrivalTime: null }, null);
    expect(changed.stages[0]).toMatchObject({ overnight: false, durationMinutes: null });
  });

  it("refuses reversed times or too many originals without dropping existing data", () => {
    const { state, ph } = planned();
    expect(() =>
      replacePlaceholder(state, ph.id, { ...dayTicket(), arrivalTime: "06:00" }, null)
    ).toThrow(/before departure/);
    expect(() =>
      replacePlaceholder(
        state,
        ph.id,
        { ...dayTicket(), documentIds: Array.from({ length: 10 }, uid) },
        null
      )
    ).toThrow(/originals/);
    expect(state.bookings[0].documentIds).toHaveLength(1);
  });

  it("hands over only the current route's actual booked leg, never a projected logbook crossing", () => {
    const { state, ph, b } = planned();
    expect(newArrivingFerry(state, b.id)).toBeNull();
    const next = replacePlaceholder(state, ph.id, dayTicket(), null);
    expect(newArrivingFerry(next, b.id)?.booking.id).toBe(ph.id);
    expect(newArrivingFerry({ ...next, stations: [...next.stations].reverse() }, b.id)).toBeNull();
    next.bookings[0].source = "existing";
    expect(newArrivingFerry(next, b.id)).toBeNull();
  });
});

describe("placeholders", () => {
  it("replacing keeps the id so stage and night still point at it", () => {
    const { state, ph, g } = planWithPlaceholder();
    state.stages = [{ ...g, bookingId: ph.id }];
    const real = booking({ amount: 548, provider: "Grimaldi", day: "2027-05-20" });
    const next = replacePlaceholder(state, ph.id, real, null);
    expect(next.bookings).toHaveLength(1);
    const row = next.bookings[0];
    expect(row.id).toBe(ph.id);
    expect(row.stageId).toBe(g.id);
    expect(row.placeholder).toBe(false);
    expect(row.estimate).toBeNull();
    expect(row.provider).toBe("Grimaldi");
    expect(row.details.replaced).toMatchObject({ estimate: { amount: 520, currency: "EUR" } });
    expect((row.details.replaced as { by?: string }).by).toBeUndefined();
    expect(next.stages[0].bookingId).toBe(ph.id);
  });

  it("updates the linked anchor item and keeps a booked night resolving", () => {
    const { state, ph, b } = planWithPlaceholder();
    state.items = [
      {
        id: uid(),
        title: "Ferry to Genoa",
        kind: "ferry",
        day: "2027-05-19",
        time: null,
        duration: null,
        timezone: null,
        place: "Genoa",
        note: "",
        booked: true,
        bookingId: ph.id,
        stationId: null,
        execution: "unconfirmed",
        source: null,
      },
    ];
    state.stations = state.stations.map((s) =>
      s.id === b.id ? { ...s, night: { kind: "booked", bookingId: ph.id } } : s
    );
    const real = booking({ day: "2027-05-20", time: "21:00", title: "Grimaldi 20 May" });
    const next = replacePlaceholder(state, ph.id, real, null);
    expect(next.items[0]).toMatchObject({
      title: "Grimaldi 20 May",
      day: "2027-05-20",
      time: "21:00",
    });
    const night = next.stations.find((s) => s.id === b.id)!.night;
    expect(night).toEqual({ kind: "booked", bookingId: ph.id });
    expect(next.bookings.some((x) => x.id === ph.id)).toBe(true);
  });

  it("gives the linked item the confirmed booking's duration, so overlap checks see it", () => {
    const { state, ph } = planWithPlaceholder();
    state.items = [
      {
        id: uid(),
        title: "Ferry to Genoa",
        kind: "ferry",
        day: "2027-05-19",
        time: null,
        duration: null,
        timezone: null,
        place: "Genoa",
        note: "",
        booked: true,
        bookingId: ph.id,
        stationId: null,
        execution: "unconfirmed",
        source: null,
      },
    ];
    const real = booking({
      day: "2027-05-19",
      time: "10:00",
      timezone: "Europe/Rome",
      arrivalDay: "2027-05-19",
      arrivalTime: "20:00",
      arrivalTimezone: "Europe/Rome",
    });
    const next = replacePlaceholder(state, ph.id, real, null);
    expect(next.items[0].duration).toBe(600);
  });

  it("refuses a second copy of the same ticket while allowing its return sailing", () => {
    const { state, ph } = planWithPlaceholder();
    state.bookings.push(booking({ reference: "ABC", time: "15:30" }));
    const ticket = booking({ reference: "abc", time: "15:30" });
    expect(() => replacePlaceholder(state, ph.id, ticket, null)).toThrow(/already in the plan/);
    const back = replacePlaceholder(
      state,
      ph.id,
      { ...ticket, originPlace: ticket.place, place: "Palermo" },
      null
    );
    expect(back.bookings.filter((b) => !b.placeholder)).toHaveLength(2);
  });

  it("refuses a replacement of another kind", () => {
    const { state, ph } = planWithPlaceholder();
    expect(() => replacePlaceholder(state, ph.id, booking({ kind: "rail" }), null)).toThrow(
      /change its kind/
    );
  });

  it("refuses an unknown placeholder id and a linked actual booking over the operation", () => {
    const { state, ph } = planWithPlaceholder();
    const op = (id: string, value: Record<string, unknown>) =>
      applyOperation(state, { type: "replace_placeholder", placeholderId: id, value }, 1);
    expect(() => op(uid(), { ...booking() })).toThrow(
      expect.objectContaining({ code: "PLAN_ITEM_NOT_FOUND" })
    );
    expect(() => op(ph.id, { ...booking(), actualBookingId: uid() })).toThrow(
      expect.objectContaining({ code: "PLAN_PROTECTED" })
    );
  });

  it("matches on the stage departure day when the placeholder has no day", () => {
    const { state } = planWithPlaceholder();
    state.bookings[0] = { ...state.bookings[0], day: null };
    expect(matchPlaceholders(booking({ day: "2027-05-20" }), state)).toHaveLength(1);
    expect(matchPlaceholders(booking({ day: "2027-05-25" }), state)).toEqual([]);
  });

  it("treats a currency change with the same amount as changed", () => {
    const { state } = planWithPlaceholder();
    const [m] = matchPlaceholders(booking({ amount: 520, currency: "USD" }), state);
    expect(m.differences).toContainEqual({
      field: "amount",
      plan: "520 EUR",
      booking: "520 USD",
      change: "changed",
    });
  });

  it("records who replaced it only when a label is given", () => {
    const { state, ph } = planWithPlaceholder();
    const next = replacePlaceholder(state, ph.id, booking(), "Alex");
    expect((next.bookings[0].details.replaced as { by?: string }).by).toBe("Alex");
  });

  it("refuses to replace a booking that is not a placeholder", () => {
    const { state, ph } = planWithPlaceholder();
    const real = replacePlaceholder(state, ph.id, booking(), null);
    expect(() => replacePlaceholder(real, ph.id, booking(), null)).toThrow(/not a placeholder/);
  });

  it("budget counts the estimate before and only the booking after", () => {
    const { state, ph } = planWithPlaceholder();
    expect(deriveBudget(state)).toMatchObject({ estimates: 520, booked: 0, paid: 0 });
    const next = applyOperation(
      state,
      { type: "replace_placeholder", placeholderId: ph.id, value: { ...booking({ amount: 548 }) } },
      1
    );
    expect(deriveBudget(next)).toMatchObject({ estimates: 0, booked: 548, total: 548 });
  });

  it("budget skips a placeholder whose stage is only in an inactive variant", () => {
    const { state, g } = planWithPlaceholder();
    const inactive: PlanState = {
      ...state,
      stages: [],
      variants: [{ id: uid(), name: "B", stations: [], stages: [g] }],
    };
    expect(deriveBudget(inactive).estimates).toBe(0);
  });

  it("counts a placeholder without an estimate as an unknown cost", () => {
    const { state } = planWithPlaceholder();
    state.bookings[0] = { ...state.bookings[0], estimate: null };
    expect(deriveBudget(state)).toMatchObject({ estimates: 0, booked: 0, unknown: 1 });
  });

  it("matches Palermo→Genoa ferry on the day before", () => {
    const { state, ph } = planWithPlaceholder();
    const matches = matchPlaceholders(
      booking({ day: "2027-05-20", amount: 548, provider: "Grimaldi" }),
      state
    );
    expect(matches).toHaveLength(1);
    expect(matches[0].bookingId).toBe(ph.id);
    expect(matches[0].variant).toBe("active");
    expect(matches[0].reasons).toEqual(expect.arrayContaining(["kind", "endpoints", "day"]));
  });

  it("does not match across kinds", () => {
    const { state } = planWithPlaceholder();
    expect(matchPlaceholders(booking({ kind: "rail" }), state)).toEqual([]);
  });

  it("does not match ports 80 km apart", () => {
    const { state } = planWithPlaceholder();
    const far = booking({
      details: {
        origin: { lat: 38.12, lon: 13.36 },
        destination: { lat: 44.41 + 0.72, lon: 8.93 },
      },
    });
    expect(matchPlaceholders(far, state)).toEqual([]);
  });

  it("matches ports a few km apart when both sides carry coordinates", () => {
    const { state } = planWithPlaceholder();
    const near = booking({
      place: "Genova Voltri",
      details: {
        origin: { lat: 38.13, lon: 13.37 },
        destination: { lat: 44.42, lon: 8.94 },
      },
    });
    expect(matchPlaceholders(near, state)).toHaveLength(1);
  });

  it("does not match a different day or different names without coordinates", () => {
    const { state } = planWithPlaceholder();
    expect(matchPlaceholders(booking({ day: "2027-05-22" }), state)).toEqual([]);
    expect(matchPlaceholders(booking({ place: "Livorno" }), state)).toEqual([]);
  });

  it("matches names without coordinates after normalising diacritics and port words", () => {
    const { state } = planWithPlaceholder();
    state.bookings[0] = { ...state.bookings[0], place: "Genöa", originPlace: "Hafen Palermo" };
    const ok = matchPlaceholders(
      booking({ originPlace: "Porto di Palermo", place: "Genoa" }),
      state
    );
    expect(ok).toHaveLength(1);
  });

  it("marks a placeholder in an inactive variant as inactive", () => {
    const { state, g } = planWithPlaceholder();
    const variantState: PlanState = {
      ...state,
      stages: [],
      variants: [{ id: uid(), name: "B", stations: [], stages: [g] }],
    };
    const m = matchPlaceholders(booking(), variantState);
    expect(m[0].variant).toBe("inactive");
  });

  it("differences mark operator as new and price as changed", () => {
    const { state } = planWithPlaceholder();
    const [m] = matchPlaceholders(booking({ provider: "Grimaldi", amount: 548 }), state);
    expect(m.differences).toEqual(
      expect.arrayContaining([
        { field: "provider", plan: null, booking: "Grimaldi", change: "new" },
        { field: "amount", plan: "520 EUR", booking: "548 EUR", change: "changed" },
      ])
    );
  });

  it("lodging must overlap the nights of its station", () => {
    const s = station("Genoa", genoa, { nights: 2, pinnedDay: "2027-05-20" });
    const g = stage(s.id, s.id);
    const hotel = (extra: Record<string, unknown>) =>
      booking({ kind: "hotel", originPlace: "", place: "Genoa", ...extra });
    const ph = hotel({
      placeholder: true,
      stageId: g.id,
      day: "2027-05-20",
      endDay: "2027-05-22",
    });
    const state: PlanState = {
      ...emptyState(),
      shape: "route",
      stations: [s],
      stages: [g],
      bookings: [ph],
    };
    expect(
      matchPlaceholders(hotel({ day: "2027-05-21", endDay: "2027-05-23" }), state)
    ).toHaveLength(1);
    expect(matchPlaceholders(hotel({ day: "2027-05-22", endDay: "2027-05-24" }), state)).toEqual(
      []
    );
  });
});
