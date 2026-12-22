import { afterAll, beforeEach, describe, expect, it } from "@jest/globals";

import { prisma } from "../../../../db";
import type { TripRouteLeg, TripStop } from "../../../../prisma";
import { makeAccount, wipeShareTestAccounts } from "../../../../routes/__tests__/sharingFixtures";
import { pickFacts, roadtripStationFacts, ROADTRIP_LEG_FACT_FIELDS } from "../../facts";
import { roadtripAdapter } from "../roadtrip";
import type { LegWire, StationWire } from "../routeParts";

/**
 * Two copies of one roadtrip whose stations never shared a key (both servers were filled from one
 * export before they were linked, 2026-11-28): applying the sender's route added every station a
 * second time and kept the member's own, so the map and the kilometres were doubled.
 */
describe("roadtrip adapter — stations that never shared a key", () => {
  let userId: string;

  beforeEach(async () => {
    await wipeShareTestAccounts();
    userId = (await makeAccount("anna-match")).id;
  });
  afterAll(async () => {
    await wipeShareTestAccounts();
    await prisma.$disconnect();
  });

  const LINE = [
    [10, 50],
    [10.5, 50.4],
    [11, 51],
  ];
  // The same camp twice on different days, and a town between: a title alone is no identity.
  const PLACES = [
    { title: "Camp Nord", lat: 50, lon: 10, day: "2024-05-01" },
    { title: "Musterstadt", lat: 51, lon: 11, day: "2024-05-02" },
    { title: "Camp Nord", lat: 50, lon: 10, day: "2024-05-03" },
  ];

  async function ownRoute(stationNotes: string | null = null, keys: (string | null)[] = []) {
    const route = await prisma.tripRoute.create({
      data: { userId, name: "Rundreise", mode: "road", kind: "roadtrip" },
    });
    const stops: TripStop[] = [];
    for (const [i, p] of PLACES.entries())
      stops.push(
        await prisma.tripStop.create({
          data: {
            routeId: route.id,
            routeOrderIdx: i,
            domain: "roadtrip",
            title: p.title,
            lat: p.lat,
            lon: p.lon,
            startDate: new Date(`${p.day}T00:00:00Z`),
            notes: i === 1 ? stationNotes : null,
            shareKey: keys[i] ?? null,
          },
        })
      );
    const legs: TripRouteLeg[] = [];
    for (let i = 0; i < 2; i++)
      legs.push(
        await prisma.tripRouteLeg.create({
          data: {
            routeId: route.id,
            fromStopId: stops[i].id,
            toStopId: stops[i + 1].id,
            distanceKm: 150,
            source: "routed",
            mode: "road",
            waypoints: LINE,
          },
        })
      );
    return { route, stops, legs };
  }

  const wireOf = (
    stops: TripStop[],
    legs: TripRouteLeg[],
    leg: Partial<LegWire> = {}
  ): { stations: StationWire[]; routeLegs: LegWire[] } => ({
    stations: stops.map((s, i) => ({
      ...roadtripStationFacts(s),
      key: `sender-${i}`,
      lodgingStayRef: null,
    })),
    routeLegs: legs.map((l, i) => ({
      ...pickFacts(l, ROADTRIP_LEG_FACT_FIELDS),
      fromKey: `sender-${i}`,
      toKey: `sender-${i + 1}`,
      ferryKey: null,
      ...leg,
    })),
  });

  const apply = (id: string, values: Record<string, unknown>) =>
    prisma.$transaction(async (tx) => {
      const [copy] = await roadtripAdapter.load(tx, [id]);
      await roadtripAdapter.apply(tx, copy, values, ["stations", "routeLegs"], copy.facts);
    });

  const stopsOf = (routeId: string) =>
    prisma.tripStop.findMany({ where: { routeId }, orderBy: { routeOrderIdx: "asc" } });
  const legsOf = (routeId: string) => prisma.tripRouteLeg.findMany({ where: { routeId } });

  it("takes over the sender's keys instead of adding every station again", async () => {
    const { route, stops, legs } = await ownRoute();
    await apply(route.id, wireOf(stops, legs));

    const after = await stopsOf(route.id);
    expect(after.map((s) => s.id)).toEqual(stops.map((s) => s.id));
    expect(after.map((s) => s.shareKey)).toEqual(["sender-0", "sender-1", "sender-2"]);
    expect(await legsOf(route.id)).toHaveLength(2);
  });

  it("keeps the member's own notes on a station matched by place, whatever key it had", async () => {
    const { route, stops, legs } = await ownRoute("Eigene Notiz", ["own-0", "own-1", "own-2"]);
    await apply(route.id, wireOf(stops, legs));

    const after = await stopsOf(route.id);
    expect(after).toHaveLength(3);
    expect(after[1]).toMatchObject({ id: stops[1].id, notes: "Eigene Notiz" });
  });

  it("keeps the line of a leg the sender sent as routed but without its line", async () => {
    const { route, stops, legs } = await ownRoute();
    await apply(route.id, wireOf(stops, legs, { waypoints: null }));
    expect((await legsOf(route.id)).map((l) => l.waypoints)).toEqual([LINE, LINE]);
  });

  it("drops the line when the sender's leg is straight", async () => {
    const { route, stops, legs } = await ownRoute();
    await apply(route.id, wireOf(stops, legs, { waypoints: null, source: "straight" }));
    expect((await legsOf(route.id)).map((l) => l.waypoints)).toEqual([null, null]);
  });

  it("adds a station of the same name on another day or at another place", async () => {
    const { route, stops, legs } = await ownRoute();
    const wire = wireOf(stops, legs);
    const elsewhere = { ...wire.stations[1], key: "new-place", lat: 52, routeOrderIdx: 3 };
    const otherDay = {
      ...wire.stations[1],
      key: "new-day",
      startDate: new Date("2024-05-09T00:00:00Z"),
      routeOrderIdx: 4,
    };
    await apply(route.id, { ...wire, stations: [...wire.stations, elsewhere, otherDay] });
    const after = await stopsOf(route.id);
    expect(after).toHaveLength(5);
    expect(after[1].id).toBe(stops[1].id);
  });
});
