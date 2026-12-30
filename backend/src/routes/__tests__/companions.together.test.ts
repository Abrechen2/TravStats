import { afterAll, beforeEach, describe, expect, it } from "@jest/globals";
import request from "supertest";

import app from "../../index";
import { prisma } from "../../db";
import { generateToken } from "../../utils/jwt";
import { haversineKm } from "../../shared/geo/haversine";
import { setClockForTests } from "../../shared/time/clock";
import { makeFullTrip, type TestAccount } from "./sharingFixtures";

/**
 * "Mit wem unterwegs" on the statistics overview: shared entries that have
 * happened, the days they cover — a day two entries share counts once — and
 * the countries the passport's visited rule proves from them. Paying an
 * expense is not travelling together.
 */
const PREFIX = "companions-together-";

async function account(name: string, domains: string[]): Promise<TestAccount> {
  const user = await prisma.user.create({
    data: { username: `${PREFIX}${name}`, passwordHash: "x", firstName: name },
  });
  await prisma.userSettings.create({
    data: { userId: user.id, data: {}, enabledDomains: domains },
  });
  return { id: user.id, username: user.username, cookie: `auth_token=${generateToken(user.id)}` };
}

const companion = (userId: string, name: string) =>
  prisma.companion.create({
    data: { userId, canonicalName: name.toLowerCase(), displayName: name, searchName: name },
  });

describe("companions — travelled together", () => {
  let anna: TestAccount;
  let full: Awaited<ReturnType<typeof makeFullTrip>>;
  let benId: string;

  beforeEach(async () => {
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
    anna = await account("anna", ["flight", "cruise", "rail"]);
    full = await makeFullTrip(anna);
    // The fixture's train leaves Lisbon for Porto: both ends in Portugal.
    await prisma.railJourney.update({
      where: { id: full.rail.id },
      data: { depCountry: "PT", arrCountry: "PT" },
    });
    const ben = await companion(anna.id, "Ben");
    benId = ben.id;
    // Ben: the flight out (1 May), the whole trip (1–8 May), the train (6 May)
    // and the flight home from Porto (8 May), which makes Portugal the
    // destination — without it the passport files Portugal as a transit.
    const home = await prisma.flight.create({
      data: {
        userId: anna.id,
        depIata: "OPO",
        depLat: 41.2481,
        depLon: -8.6814,
        arrIata: "FRA",
        arrLat: 50.0379,
        arrLon: 8.5622,
        departureTime: new Date("2025-05-08T12:00:00.000Z"),
        arrivalTime: new Date("2025-05-08T15:30:00.000Z"),
        depTimezone: "Europe/Lisbon",
        arrTimezone: "Europe/Berlin",
        depPrecision: "minute",
        arrPrecision: "minute",
        status: "flown",
      },
    });
    await prisma.flightCompanion.createMany({
      data: [
        { flightId: full.flight.id, companionId: ben.id, position: 0 },
        { flightId: home.id, companionId: ben.id, position: 0 },
      ],
    });
    await prisma.tripCompanion.create({
      data: { tripId: full.trip.id, companionId: ben.id, position: 0 },
    });
    await prisma.railJourneyCompanion.create({
      data: { railJourneyId: full.rail.id, companionId: ben.id, position: 0 },
    });
    // A planned flight with Ben is not yet a flight together.
    const planned = await prisma.flight.create({
      data: {
        userId: anna.id,
        depIata: "LIS",
        depLat: 38.7742,
        depLon: -9.1342,
        arrIata: "FRA",
        arrLat: 50.0379,
        arrLon: 8.5622,
        departureTime: new Date("2099-01-01T08:00:00.000Z"),
        status: "planned",
      },
    });
    await prisma.flightCompanion.create({
      data: { flightId: planned.id, companionId: ben.id, position: 0 },
    });
    // Carl only paid for dinner.
    const carl = await companion(anna.id, "Carl");
    await prisma.tripExpense.create({
      data: {
        userId: anna.id,
        tripId: full.trip.id,
        kind: "food",
        amount: 30,
        currency: "EUR",
        payerCompanionId: carl.id,
      },
    });
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
    await prisma.$disconnect();
  });

  const together = (who: TestAccount) =>
    request(app).get("/api/v1/companions/together").set("Cookie", who.cookie).expect(200);
  const evidence = (who: TestAccount, key: string) =>
    request(app)
      .get(`/api/v1/evidence/ranking/${encodeURIComponent(key)}`)
      .set("Cookie", who.cookie);

  it("counts entries per kind, and the days they cover once", async () => {
    const res = await together(anna);
    expect(res.body.kinds).toEqual(["flight", "trip", "cruise", "rail"]);
    expect(res.body.companions).toHaveLength(1);
    expect(res.body.companions[0]).toMatchObject({
      id: benId,
      name: "Ben",
      entries: 4,
      perKind: { flight: 2, trip: 1, cruise: 0, rail: 1 },
      // 1–8 May from the trip; the flights' and the train's days are inside it.
      days: 8,
      lastTogether: "2025-05-08",
    });
  });

  it("counts the countries the passport's visited rule proves, and abstains without proof", async () => {
    const res = await together(anna);
    expect(res.body.companions[0].countries).toBe(1); // Portugal; Frankfurt is where it began

    // Dana was only on the trip: a trip proves no country, so nothing is claimed.
    const dana = await companion(anna.id, "Dana");
    await prisma.tripCompanion.create({
      data: { tripId: full.trip.id, companionId: dana.id, position: 1 },
    });
    const again = await together(anna);
    const row = again.body.companions.find((c: { id: string }) => c.id === dana.id);
    expect(row).toMatchObject({ entries: 1, days: 8, countries: null });
  });

  it("follows the domain switch: a hidden domain's entries are not counted", async () => {
    await prisma.userSettings.update({
      where: { userId: anna.id },
      data: { enabledDomains: ["flight"] },
    });
    const res = await together(anna);
    expect(res.body.kinds).toEqual(["flight", "trip"]);
    expect(res.body.companions[0]).toMatchObject({ entries: 3, perKind: { flight: 2, trip: 1 } });
    await evidence(anna, `companion:rail:${benId}`).expect(404);
  });

  it("opens each figure's evidence: the days union and the entries behind it", async () => {
    const days = await evidence(anna, `companion:days:${benId}`).expect(200);
    expect(days.body.measure).toMatchObject({ aggregation: "distinct", unit: "days", value: 8 });
    expect(days.body.entries.map((e: { domain: string }) => e.domain).sort()).toEqual([
      "flight",
      "flight",
      "rail",
      "trip",
    ]);

    const countries = await evidence(anna, `companion:countries:${benId}`).expect(200);
    expect(countries.body.measure.value).toBe(1);
    const credited = new Set(
      countries.body.entries.flatMap((e: { credits: string[] }) => e.credits)
    );
    expect([...credited]).toEqual(["PT"]);

    const flights = await evidence(anna, `companion:flight:${benId}`).expect(200);
    expect(flights.body.measure).toMatchObject({ aggregation: "sum", value: 2 });
    expect(flights.body.entries.map((e: { id: string }) => e.id)).toContain(full.flight.id);
  });

  it("answers 404 for another account's companion", async () => {
    const eve = await account("eve", ["flight"]);
    await evidence(eve, `companion:days:${benId}`).expect(404);
    const res = await together(eve);
    expect(res.body.companions).toEqual([]);
  });

  // Found by the Codex review: stays name their companions as text only, and
  // contributed nothing here.
  it("counts a stay that names the companion, once its check-out is past", async () => {
    await prisma.userSettings.update({
      where: { userId: anna.id },
      data: { enabledDomains: ["flight", "cruise", "rail", "lodging"] },
    });
    await prisma.lodging.update({ where: { id: full.lodging.id }, data: { isoCountryCode: "PT" } });
    const eva = await companion(anna.id, "Eva");
    // Eva is on the finished stay (1–4 May); a name with no catalogue row is ignored.
    await prisma.lodgingStay.update({
      where: { id: full.stay.id },
      data: { companions: ["EVA", "Nobody Catalogued"] },
    });
    // A stay still ahead does not count yet.
    await prisma.lodgingStay.create({
      data: {
        userId: anna.id,
        lodgingId: full.lodging.id,
        checkIn: new Date("2099-05-01T00:00:00.000Z"),
        checkOut: new Date("2099-05-04T00:00:00.000Z"),
        status: "booked",
        companions: ["Eva"],
      },
    });
    const res = await together(anna);
    expect(res.body.kinds).toContain("lodging");
    const row = res.body.companions.find((c: { id: string }) => c.id === eva.id);
    expect(row).toMatchObject({ entries: 1, perKind: { lodging: 1 }, days: 3, countries: 1 });

    const ev = await evidence(anna, `companion:lodging:${eva.id}`).expect(200);
    expect(ev.body.measure.value).toBe(1);
    expect(ev.body.entries[0].id).toBe(full.stay.id);
  });

  it("counts a started TravPlan trip only after its first actual entry", async () => {
    const guest = await companion(anna.id, "Robin");
    const start = new Date("2026-12-27T00:00:00Z");
    const trip = await prisma.trip.create({
      data: {
        userId: anna.id,
        name: "Lisbon",
        startDay: start,
        endDay: new Date("2026-12-31T00:00:00Z"),
        companionLinks: { create: { companionId: guest.id, position: 0 } },
        travelPlan: { create: { createRef: "lisbon", state: {} } },
      },
    });
    const row = async () =>
      (await together(anna)).body.companions.find((c: { id: string }) => c.id === guest.id);
    setClockForTests("2026-12-30T12:00:00Z");
    try {
      expect(await row()).toBeUndefined();
      await prisma.tripJournalEntry.create({
        data: { tripId: trip.id, date: start, day: start, title: "Day one", body: "Arrived." },
      });
      expect(await row()).toMatchObject({ entries: 1, perKind: { trip: 1 }, days: 4 });
    } finally {
      setClockForTests(null);
    }
  });

  // Codex design note: "today" is the user's own day (ADR 0002), and days are
  // the union of the entries' intervals.
  it("ends an ongoing trip at today in the user's zone, and unions overlapping trips", async () => {
    await prisma.userSettings.update({
      where: { userId: anna.id },
      data: { data: { display: { timezone: "Pacific/Kiritimati" } } },
    });
    const fay = await companion(anna.id, "Fay");
    const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
    const trip = (name: string, from: string, to: string) =>
      prisma.trip.create({
        data: {
          userId: anna.id,
          name,
          startDay: day(from),
          endDay: day(to),
          companionLinks: { create: { companionId: fay.id, position: 0 } },
        },
      });
    await trip("A", "2030-03-01", "2030-03-05");
    await trip("B", "2030-03-03", "2030-03-20");
    // 23:30 UTC on 6 March is already 7 March in Kiritimati (UTC+14).
    setClockForTests("2030-03-06T23:30:00.000Z");
    try {
      const res = await together(anna);
      const row = res.body.companions.find((c: { id: string }) => c.id === fay.id);
      expect(row).toMatchObject({ entries: 2, days: 7, lastTogether: "2030-03-07" });
    } finally {
      setClockForTests(null);
    }
  });

  // Extension: shared flight km and the first / last shared journey.
  it("sums the shared flights' km (stored first, great circle second) and names first and last journey", async () => {
    const res = await together(anna);
    const ben = res.body.companions.find((c: { id: string }) => c.id === benId);
    // 1900 stored on the outbound; the flight home has only coordinates; the planned one is out.
    const home = haversineKm({ lat: 41.2481, lon: -8.6814 }, { lat: 50.0379, lon: 8.5622 });
    expect(ben.flightKm).toBe(Math.round(1900 + home));
    // Journeys are not the umbrella trip: the first is the outbound flight, the last the flight home.
    expect(ben.firstJourney).toMatchObject({
      day: "2025-05-01",
      kind: "flight",
      id: full.flight.id,
    });
    expect(ben.lastJourney).toMatchObject({ day: "2025-05-08", kind: "flight" });
    expect(ben.lastJourney.id).not.toBe(full.flight.id);
    expect(ben.lastJourney.href).toEqual(expect.any(String));
    expect(ben.lastTogether).toBe("2025-05-08");
  });

  it("answers null, not 0, for km where no shared flight has a distance, and falls back to the trip", async () => {
    const dana = await companion(anna.id, "Dana");
    await prisma.tripCompanion.create({
      data: { tripId: full.trip.id, companionId: dana.id, position: 1 },
    });
    // Hal: a flown flight whose airports have no coordinates and no stored distance.
    const hal = await companion(anna.id, "Hal");
    const blind = await prisma.flight.create({
      data: {
        userId: anna.id,
        depIata: "XXX",
        depLat: 0,
        depLon: 0,
        arrIata: "YYY",
        arrLat: 0,
        arrLon: 0,
        departureTime: new Date("2025-04-01T08:00:00.000Z"),
        depTimezone: "UTC",
        arrTimezone: "UTC",
        depPrecision: "minute",
        arrPrecision: "minute",
        status: "flown",
      },
    });
    await prisma.flightCompanion.create({
      data: { flightId: blind.id, companionId: hal.id, position: 0 },
    });
    const res = await together(anna);
    const find = (id: string) => res.body.companions.find((c: { id: string }) => c.id === id);
    expect(find(dana.id).flightKm).toBeNull();
    expect(find(dana.id).firstJourney).toMatchObject({ kind: "trip", id: full.trip.id });
    expect(find(hal.id).flightKm).toBeNull();
    expect(find(hal.id).entries).toBe(1);
  });

  it("names a shared trip years before any shared flight as the first journey", async () => {
    const ivy = await companion(anna.id, "Ivy");
    const early = await prisma.trip.create({
      data: {
        userId: anna.id,
        name: "Early",
        startDay: new Date("2020-06-01T00:00:00.000Z"),
        endDay: new Date("2020-06-05T00:00:00.000Z"),
        companionLinks: { create: { companionId: ivy.id, position: 0 } },
      },
    });
    await prisma.flightCompanion.create({
      data: { flightId: full.flight.id, companionId: ivy.id, position: 2 },
    });
    const res = await together(anna);
    const row = res.body.companions.find((c: { id: string }) => c.id === ivy.id);
    expect(row.firstJourney).toMatchObject({ kind: "trip", id: early.id, day: "2020-06-01" });
    expect(row.lastJourney).toMatchObject({ kind: "flight", id: full.flight.id });
  });

  it("picks first and last across two domains: a train, then a flight", async () => {
    const gus = await companion(anna.id, "Gus");
    await prisma.railJourneyCompanion.create({
      data: { railJourneyId: full.rail.id, companionId: gus.id, position: 1 },
    });
    const flightHome = await prisma.flightCompanion.findFirst({
      where: { companionId: benId, NOT: { flightId: full.flight.id }, flight: { status: "flown" } },
    });
    await prisma.flightCompanion.create({
      data: { flightId: flightHome!.flightId, companionId: gus.id, position: 1 },
    });
    const res = await together(anna);
    const row = res.body.companions.find((c: { id: string }) => c.id === gus.id);
    expect(row.firstJourney).toMatchObject({ kind: "rail", id: full.rail.id });
    expect(row.lastJourney).toMatchObject({
      kind: "flight",
      id: flightHome!.flightId,
      day: "2025-05-08",
    });
  });
});
