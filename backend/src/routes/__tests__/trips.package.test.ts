import request from "supertest";
import app from "../../index";
import { prisma } from "../../db";
import { hashPassword } from "../../utils/password";
import { generateToken } from "../../utils/jwt";
import { parsePackageText } from "../../services/trip/package/parsePackage";
import { PACKAGE_COST_BOOKING_SELECT } from "../../shared/packageBooking";
import { computeDedupedTotalCost } from "../../utils/stats/dedupedCost";
import { loadDrafts, matchInput } from "../../services/trip/package/__tests__/draftTemplates";

/**
 * Package tour → trip, end to end over the two routes (plan 2026-09-05 P3).
 * The invoice reading comes from the Berge & Meer draft template run on its
 * own invented test document; the travel-documents reading of the SAME
 * booking is written out here, because the draft's own case is a different
 * (invented) booking.
 */
const stamp = Date.now();

const invoiceReading = (): Record<string, unknown> => {
  const [invoice] = loadDrafts();
  const parsed = parsePackageText(matchInput(invoice), [invoice]);
  if (!parsed.reading) throw new Error("the invoice draft did not read");
  return parsed.reading as unknown as Record<string, unknown>;
};

/** The travel documents of the invoice's booking: legs by city, the hotels. */
const documentsReading = {
  bookingReference: "9z123456",
  issuedOn: "2026-01-30",
  flights: [
    {
      flightNumber: "ET0707",
      date: "2026-04-14",
      depCity: "Frankfurt",
      arrCity: "Addis Ababa",
      depTime: "21:35",
      arrTime: "06:25",
      arrDayOffset: 1,
    },
  ],
  stays: [
    {
      name: "Savanna Example Lodge",
      checkIn: "2026-04-15",
      checkOut: "2026-04-19",
      city: "Nanyuki",
      country: "Kenia",
      board: "Halbpension",
    },
    {
      name: "Hotel Seeblick Muster",
      checkIn: "2026-04-19",
      checkOut: "2026-04-26",
      city: "Naivasha",
      country: "Kenia",
    },
  ],
};

describe("POST /trips/package/{preview,commit}", () => {
  let cookie: string;
  let userId: string;
  let strangerId: string;

  beforeAll(async () => {
    const passwordHash = await hashPassword("password123");
    userId = (await prisma.user.create({ data: { username: `pkg-${stamp}`, passwordHash } })).id;
    strangerId = (await prisma.user.create({ data: { username: `pkg-x-${stamp}`, passwordHash } }))
      .id;
    cookie = `auth_token=${generateToken(userId)}`;
  });

  afterAll(async () => {
    await prisma.document.deleteMany({ where: { userId: { in: [userId, strangerId] } } });
    await prisma.user.deleteMany({ where: { id: { in: [userId, strangerId] } } });
    await prisma.$disconnect();
  });

  const preview = (body: Record<string, unknown>) =>
    request(app).post("/api/v1/trips/package/preview").set("Cookie", cookie).send(body);
  const commit = (body: Record<string, unknown>) =>
    request(app).post("/api/v1/trips/package/commit").set("Cookie", cookie).send(body);

  const keptDocument = (owner: string, extra: Record<string, unknown> = {}) =>
    prisma.document.create({
      data: {
        userId: owner,
        storedName: `${Math.random()}.pdf`,
        mimetype: "application/pdf",
        sizeBytes: 1,
        sha256: "0".repeat(64),
        format: "pdf",
        source: "parse",
        ...extra,
      },
    });

  it("proposes to create everything for a booking the logbook has never seen", async () => {
    const res = await preview({ reading: invoiceReading() }).expect(200);
    expect(res.body.success).toBe(true);
    const { proposal } = res.body.data;
    expect(proposal.trip).toMatchObject({
      action: "create",
      name: "Kenia & Tansania – Erlebnisreise",
      startDate: "2026-04-14",
      endDate: "2026-04-27",
    });
    expect(proposal.booking).toMatchObject({ action: "create", price: 2899, currency: "EUR" });
    expect(proposal.flights.map((f: { action: string }) => f.action)).toEqual([
      "create",
      "create",
      "create",
      "create",
    ]);
    expect(proposal.warnings).toEqual([]);
    expect(await prisma.trip.count({ where: { userId } })).toBe(0);
  });

  it("writes the invoice as one trip, one booking and four flights, and files the PDF", async () => {
    const document = await keptDocument(userId, {
      parsedDomain: "package",
      parsedPayload: { domain: "package", package: invoiceReading() },
    });
    const res = await commit({ documentId: document.id }).expect(201);
    const result = res.body.data;
    expect(result.trip.action).toBe("create");

    const trip = await prisma.trip.findUniqueOrThrow({ where: { id: result.trip.id } });
    expect(trip.name).toBe("Kenia & Tansania – Erlebnisreise");
    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: result.booking.id } });
    expect(booking).toMatchObject({ tripId: trip.id, pnr: "9Z123456", price: 2899 });
    // FX on the issue day, never on the day of the import.
    expect(booking.fxRateDate?.toISOString()).toBe("2026-01-27T00:00:00.000Z");

    const flights = await prisma.flight.findMany({
      where: { userId },
      orderBy: { departureTime: "asc" },
    });
    expect(flights.map((f) => f.flightNumber)).toEqual(["ET707", "ET308", "ET309", "ET706"]);
    expect(flights.every((f) => f.tripId === trip.id && f.bookingId === booking.id)).toBe(true);
    expect(flights[0]).toMatchObject({ depIata: "FRA", arrIata: "ADD", airlineIata: "ET" });
    // 21:35 in Frankfurt (CEST) is 19:35Z; the +1 arrival lands the next day.
    expect(flights[0].departureTime?.toISOString()).toBe("2026-04-14T19:35:00.000Z");
    expect(flights[0].arrivalTime?.toISOString()).toBe("2026-04-15T03:25:00.000Z");

    const filed = await prisma.document.findUniqueOrThrow({ where: { id: document.id } });
    expect(filed.tripId).toBe(trip.id);
  });

  it("recognises the same invoice again and writes nothing new", async () => {
    const before = await prisma.flight.count({ where: { userId } });
    const res = await commit({ reading: invoiceReading() }).expect(201);
    expect(res.body.data.trip.action).toBe("attach");
    expect(res.body.data.proposal.trip.matchedBy).toBe("bookingReference");
    expect(res.body.data.flights.map((f: { reason?: string }) => f.reason)).toEqual([
      "duplicate",
      "duplicate",
      "duplicate",
      "duplicate",
    ]);
    expect(await prisma.flight.count({ where: { userId } })).toBe(before);
    expect(await prisma.trip.count({ where: { userId } })).toBe(1);
    expect(await prisma.booking.count({ where: { userId } })).toBe(1);
  });

  it("completes the trip from the travel documents: hotels added, flights matched by city", async () => {
    const res = await commit({ reading: documentsReading }).expect(201);
    const result = res.body.data;
    expect(result.trip.action).toBe("attach");
    expect(result.booking.action).toBe("attach");
    // Frankfurt → FRA and Addis Ababa → ADD through the catalogue; ET0707 is ET707.
    expect(result.proposal.flights[0]).toMatchObject({
      action: "skip",
      reason: "duplicate",
      departure: { iata: "FRA", status: "resolved" },
      arrival: { iata: "ADD", status: "resolved" },
    });
    expect(result.stays.map((s: { action: string }) => s.action)).toEqual(["create", "create"]);

    const stays = await prisma.lodgingStay.findMany({
      where: { userId },
      include: { lodging: true },
      orderBy: { checkIn: "asc" },
    });
    expect(stays.map((s) => s.lodging.name)).toEqual([
      "Savanna Example Lodge",
      "Hotel Seeblick Muster",
    ]);
    expect(
      stays.every((s) => s.tripId === result.trip.id && s.bookingId === result.booking.id)
    ).toBe(true);
    expect(stays[0].board).toBe("half");
    // The documents carry no price: the invoice's stands.
    const booking = await prisma.booking.findUniqueOrThrow({ where: { id: result.booking.id } });
    expect(booking.price).toBe(2899);
  });

  it("the package import makes one package booking: its flights are no flight price until split (forgejo#430)", async () => {
    const booking = await prisma.booking.findFirstOrThrow({ where: { userId } });
    const res = await request(app)
      .get(`/api/v1/trips/bookings/${booking.id}`)
      .set("Cookie", cookie)
      .expect(200);
    expect(res.body.isPackage).toBe(true);
    const kinds = new Set(res.body.items.map((i: { kind: string }) => i.kind));
    expect(kinds).toEqual(new Set(["flight", "stay"]));
    const flights = await prisma.flight.findMany({
      where: { userId, bookingId: booking.id },
      select: {
        id: true,
        price: true,
        taxes: true,
        fees: true,
        currency: true,
        priceBase: true,
        fxBaseCurrency: true,
        bookingId: true,
        booking: { select: PACKAGE_COST_BOOKING_SELECT },
      },
    });
    const cost = computeDedupedTotalCost(flights, "EUR");
    expect(cost.base).toBeNull();
    expect(cost.packagedFlights).toBe(flights.length);
  });

  it("keeps a stored price and says so when a later document disagrees", async () => {
    const res = await preview({ reading: { ...invoiceReading(), totalPrice: 2999 } }).expect(200);
    const { proposal } = res.body.data;
    expect(proposal.booking.storedPrice).toEqual({ price: 2899, currency: "EUR" });
    expect(proposal.warnings).toContainEqual({ code: "priceConflict", subject: "9Z123456" });
  });

  it("stores the deadlines a package reading carries on the new booking (forgejo#285)", async () => {
    const res = await commit({
      reading: {
        bookingReference: "DL-285",
        issuedOn: "2026-02-01",
        freeCancellationUntil: "2026-03-01T12:00",
        deadlineZone: "Africa/Nairobi",
        paymentDueOn: "2026-03-15",
      },
    }).expect(201);
    const booking = await prisma.booking.findUniqueOrThrow({
      where: { id: res.body.data.booking.id },
    });
    // 12:00 in Nairobi (UTC+3) is 09:00Z; the payment day carries no zone.
    expect(booking.freeCancellationUntil?.toISOString()).toBe("2026-03-01T09:00:00.000Z");
    expect(booking.freeCancellationZone).toBe("Africa/Nairobi");
    expect(booking.paymentDueOn?.toISOString().slice(0, 10)).toBe("2026-03-15");

    // A day alone needs no zone and stays a day; a time without one is left out.
    const dayOnly = await commit({
      reading: {
        bookingReference: "DL-286",
        issuedOn: "2026-02-01",
        freeCancellationUntil: "2026-03-01",
      },
    }).expect(201);
    const dayBooking = await prisma.booking.findUniqueOrThrow({
      where: { id: dayOnly.body.data.booking.id },
    });
    expect(dayBooking.freeCancellationOn?.toISOString().slice(0, 10)).toBe("2026-03-01");
    expect(dayBooking.freeCancellationUntil).toBeNull();

    // A later document of the same booking only fills what is still empty.
    await prisma.booking.update({
      where: { id: dayBooking.id },
      data: { paymentDueOn: new Date("2026-03-10T00:00:00Z") },
    });
    const later = await commit({
      reading: {
        bookingReference: "DL-286",
        issuedOn: "2026-02-02",
        freeCancellationUntil: "2026-03-05",
        paymentDueOn: "2026-03-20",
      },
    }).expect(201);
    expect(later.body.data.booking).toMatchObject({ action: "attach", id: dayBooking.id });
    expect(later.body.data.booking).not.toHaveProperty("filledDeadlines");
    const kept = await prisma.booking.findUniqueOrThrow({ where: { id: dayBooking.id } });
    expect(kept.freeCancellationOn?.toISOString().slice(0, 10)).toBe("2026-03-01");
    expect(kept.paymentDueOn?.toISOString().slice(0, 10)).toBe("2026-03-10");

    const unplaced = await commit({
      reading: {
        bookingReference: "DL-287",
        issuedOn: "2026-02-01",
        freeCancellationUntil: "2026-03-01T12:00",
      },
    }).expect(201);
    const unplacedBooking = await prisma.booking.findUniqueOrThrow({
      where: { id: unplaced.body.data.booking.id },
    });
    expect(unplacedBooking.freeCancellationUntil).toBeNull();
    expect(unplacedBooking.freeCancellationOn).toBeNull();

    // ...and an attached booking that holds none takes the document's.
    const filled = await commit({
      reading: {
        bookingReference: "DL-287",
        issuedOn: "2026-02-02",
        freeCancellationUntil: "2026-03-01T12:00",
        deadlineZone: "Africa/Nairobi",
        paymentDueOn: "2026-03-15",
      },
    }).expect(201);
    expect(filled.body.data.booking).toMatchObject({
      action: "attach",
      filledDeadlines: ["freeCancellationUntil", "paymentDueOn"],
    });
    const filledBooking = await prisma.booking.findUniqueOrThrow({
      where: { id: unplacedBooking.id },
    });
    expect(filledBooking.freeCancellationUntil?.toISOString()).toBe("2026-03-01T09:00:00.000Z");
  });

  it("never guesses an airport: an ambiguous city skips the leg until the reviewer picks one", async () => {
    const reading = {
      bookingReference: "AMB-1",
      issuedOn: "2025-12-07",
      flights: [
        {
          flightNumber: "KQ100",
          date: "2026-06-28",
          depCity: "Nairobi",
          arrIata: "MBA",
          depTime: "08:00",
          arrTime: "09:00",
        },
      ],
    };
    const first = await preview({ reading }).expect(200);
    const leg = first.body.data.proposal.flights[0];
    expect(leg).toMatchObject({ action: "skip", reason: "unresolvedAirport" });
    expect(leg.departure.status).toBe("ambiguous");
    expect(leg.departure.candidates.map((c: { iata: string }) => c.iata)).toEqual(
      expect.arrayContaining(["NBO", "WIL"])
    );
    expect(first.body.data.proposal.warnings).toContainEqual({
      code: "airportAmbiguous",
      subject: "Nairobi",
    });

    const chosen = await commit({ reading, choices: { airports: { Nairobi: "NBO" } } }).expect(201);
    expect(chosen.body.data.flights[0].action).toBe("create");
    const flight = await prisma.flight.findUniqueOrThrow({
      where: { id: chosen.body.data.flights[0].id },
    });
    expect(flight.depIata).toBe("NBO");
  });

  // A code the catalogue does not hold was proposed "create" and then failed
  // the WHOLE package with a 422 at commit. The leg waits for the reviewer
  // instead, named in the review, and a corrected code brings it in.
  it("skips a leg whose airport code the catalogue lacks, until the reviewer corrects it", async () => {
    const reading = {
      bookingReference: "UNK-1",
      issuedOn: "2025-12-07",
      flights: [
        {
          flightNumber: "KQ104",
          date: "2026-06-29",
          depIata: "ZZQ",
          arrIata: "MBA",
          depTime: "08:00",
          arrTime: "09:00",
        },
      ],
    };
    const first = await preview({ reading }).expect(200);
    expect(first.body.data.proposal.flights[0]).toMatchObject({
      action: "skip",
      reason: "unresolvedAirport",
      departure: { iata: "ZZQ", status: "unknown" },
    });
    expect(first.body.data.proposal.warnings).toContainEqual({
      code: "airportUnknown",
      subject: "ZZQ",
    });

    const unfixed = await commit({ reading }).expect(201);
    expect(unfixed.body.data.flights[0]).toMatchObject({ action: "skip" });

    const fixed = await commit({ reading, choices: { airports: { ZZQ: "NBO" } } }).expect(201);
    expect(fixed.body.data.flights[0].action).toBe("create");
    const flight = await prisma.flight.findUniqueOrThrow({
      where: { id: fixed.body.data.flights[0].id },
    });
    expect(flight.depIata).toBe("NBO");
  });

  it("attaches a hand-typed flight of the same number and day instead of doubling it", async () => {
    const typed = await prisma.flight.create({
      data: {
        userId,
        flightNumber: "LH 400",
        depIata: "FRA",
        arrIata: "JFK",
        depLat: 50.03,
        depLon: 8.57,
        arrLat: 40.64,
        arrLon: -73.78,
        depTimezone: "Europe/Berlin",
        departureTime: new Date("2026-07-29T08:00:00Z"),
        arrivalTime: new Date("2026-07-29T16:00:00Z"),
      },
    });
    const res = await commit({
      reading: {
        bookingReference: "ATT-1",
        issuedOn: "2025-12-29",
        flights: [
          {
            flightNumber: "LH400",
            date: "2026-07-29",
            depIata: "FRA",
            arrIata: "JFK",
            depTime: "10:00",
            arrTime: "12:40",
          },
        ],
      },
    }).expect(201);
    expect(res.body.data.flights[0]).toMatchObject({ action: "attach", id: typed.id });
    const stored = await prisma.flight.findUniqueOrThrow({ where: { id: typed.id } });
    expect(stored.tripId).toBe(res.body.data.trip.id);
    expect(stored.bookingId).toBe(res.body.data.booking.id);
  });

  it("writes a dated cruise on the trip, and reports an undated one instead of inventing days", async () => {
    const cruise = {
      bookingReference: "CRU-1",
      issuedOn: "2025-12-02",
      cruiseShip: "Example Star",
      cruiseFrom: "Hamburg",
      cruiseTo: "Bergen",
      cruiseCabin: "8123",
    };
    const undated = await preview({ reading: cruise }).expect(200);
    expect(undated.body.data.proposal.cruise).toMatchObject({ action: "skip", reason: "undated" });
    expect(undated.body.data.proposal.warnings).toContainEqual({
      code: "cruiseUndated",
      subject: "Example Star",
    });

    const res = await commit({
      reading: { ...cruise, cruiseStart: "2026-05-28", cruiseEnd: "2026-06-04" },
    }).expect(201);
    expect(res.body.data.cruise.action).toBe("create");
    const stored = await prisma.cruise.findUniqueOrThrow({
      where: { id: res.body.data.cruise.id },
    });
    expect(stored).toMatchObject({
      shipNameOverride: "Example Star",
      routeName: "Hamburg – Bergen",
      cabinNumber: "8123",
      tripId: res.body.data.trip.id,
      bookingId: res.body.data.booking.id,
    });
  });

  it("writes the cruise's start and end zone from the ports it names, and none when they are unknown", async () => {
    const ports = await Promise.all([
      prisma.port.create({
        data: { name: `Zonetest Alpha ${stamp}`, lat: 53.54, lon: 9.97, timezone: "Europe/Berlin" },
      }),
      prisma.port.create({
        data: { name: `Zonetest Beta ${stamp}`, lat: 60.39, lon: 5.32, timezone: "Europe/Oslo" },
      }),
    ]);
    try {
      const reading = {
        bookingReference: "CRU-Z",
        issuedOn: "2025-12-02",
        cruiseShip: "Example Star",
        cruiseFrom: `Zonetest Alpha ${stamp}`,
        cruiseTo: `Zonetest Beta ${stamp}`,
        cruiseStart: "2026-05-28",
        cruiseEnd: "2026-06-04",
      };
      const res = await commit({ reading }).expect(201);
      const stored = await prisma.cruise.findUniqueOrThrow({
        where: { id: res.body.data.cruise.id },
      });
      expect(stored.startZone).toBe("Europe/Berlin");
      expect(stored.endZone).toBe("Europe/Oslo");
      expect(stored.startDay?.toISOString().slice(0, 10)).toBe("2026-05-28");

      const unknown = await commit({
        reading: {
          ...reading,
          bookingReference: "CRU-Z2",
          cruiseFrom: "Nowhere Quay",
          cruiseTo: "Nowhere Pier",
        },
      }).expect(201);
      const none = await prisma.cruise.findUniqueOrThrow({
        where: { id: unknown.body.data.cruise.id },
      });
      expect(none.startZone).toBeNull();
      expect(none.endZone).toBeNull();
    } finally {
      await prisma.cruise.deleteMany({ where: { userId } });
      await prisma.port.deleteMany({ where: { id: { in: ports.map((p) => p.id) } } });
    }
  });

  it("refuses a leg that cannot be a flight with its own reason, and writes nothing", async () => {
    const trips = await prisma.trip.count({ where: { userId } });
    const res = await commit({
      reading: {
        bookingReference: "BAD-1",
        issuedOn: "2025-12-29",
        flights: [
          {
            flightNumber: "LH401",
            date: "2026-07-30",
            depIata: "FRA",
            arrIata: "JFK",
            depTime: "10:00",
            arrTime: "03:00",
          },
        ],
      },
    }).expect(422);
    expect(res.body.code).toBe("PACKAGE_FLIGHT_INVALID");
    expect(res.body.field).toBe("flights[0]");
    expect(await prisma.trip.count({ where: { userId } })).toBe(trips);
  });

  it("answers an invalid reading with the contract paths", async () => {
    const res = await preview({ reading: { issuedOn: "2025-12-29" } }).expect(422);
    expect(res.body.code).toBe("PACKAGE_READING_INVALID");
    expect(res.body.issues).toMatch(/^bookingReference/);
  });

  it("refuses an oversized request body before reading it", async () => {
    const airports = Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`City ${i}`, "FRA"]));
    const tooManyPicks = await preview({ reading: invoiceReading(), choices: { airports } });
    expect(tooManyPicks.status).toBe(400);

    const reading = Object.fromEntries(Array.from({ length: 41 }, (_, i) => [`k${i}`, 1]));
    expect((await preview({ reading })).status).toBe(400);

    // Inside the bounds of the request, the contract bounds every string and list.
    const longCity = await preview({
      reading: {
        ...invoiceReading(),
        flights: [
          { flightNumber: "ET707", date: "2026-04-14", depCity: "x".repeat(500), arrIata: "ADD" },
        ],
      },
    });
    expect(longCity.status).toBe(422);
    expect(longCity.body.code).toBe("PACKAGE_READING_INVALID");
  });

  it("says when a document holds no package reading, and hides another account's", async () => {
    const plain = await keptDocument(userId, { parsedDomain: "flight", parsedPayload: {} });
    const missing = await preview({ documentId: plain.id }).expect(422);
    expect(missing.body.code).toBe("PACKAGE_READING_MISSING");

    const theirs = await keptDocument(strangerId, {
      parsedDomain: "package",
      parsedPayload: { domain: "package", package: invoiceReading() },
    });
    await preview({ documentId: theirs.id }).expect(404);
  });
});
