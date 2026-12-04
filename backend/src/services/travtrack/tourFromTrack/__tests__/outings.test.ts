import {
  findOutings,
  homeCircle,
  homeReturnAfter,
  prefillSpan,
  standstillSpan,
  type Fix,
} from "../outings";

/**
 * "Tour aus Track" (spec 2026-12-03): the home-to-home detection the dialog
 * is pre-filled with, the same-day outing finder, and the standstill fallback.
 */

const MIN = 60_000;
const T0 = Date.parse("2026-10-12T06:00:00Z");
const HOME = { lat: 48.0, lon: 7.8 };
/** About 1.1 km per 0.01° of latitude. */
const at = (m: number, dLat: number): Fix => ({
  t: T0 + m * MIN,
  lat: HOME.lat + dLat,
  lon: HOME.lon,
});

/** Home until 07:00, out 33 km, back within 2 km at 08:27 and home at 09:00. */
const ride = (startMin = 0): Fix[] => [
  at(startMin, 0),
  at(startMin + 60, 0.001),
  ...Array.from({ length: 30 }, (_, i) => at(startMin + 61 + i, 0.01 * (i + 1))),
  ...Array.from({ length: 28 }, (_, i) => at(startMin + 120 + i, 0.29 - 0.01 * i)),
  at(startMin + 180, 0.0005),
];

describe("tour from track — home-to-home detection", () => {
  it("pre-fills from the last fix at home before leaving to the first one back", () => {
    const span = prefillSpan(ride(), [], { at: HOME, radiusKm: 1.5 });
    expect(span).toEqual({ fromMs: T0 + 61 * MIN, untilMs: T0 + 180 * MIN, source: "home" });
  });

  it("reads home at the edge of a privacy zone that hides every fix at the door", () => {
    // The zone (2 km) cut everything closer: the first fix left is at its edge, 2.2 km out.
    const cut = ride().filter((f) => Math.abs(f.lat - HOME.lat) * 111 > 2);
    const circle = homeCircle(HOME, [{ lat: HOME.lat, lon: HOME.lon, radiusM: 2000 }]);
    expect(circle.cut).toBe(true);
    expect(circle.radiusKm).toBeCloseTo(3.5, 5);
    // Without the zone in the circle the day has no home fix at all, and no outing.
    expect(findOutings(cut, HOME, 1.5)).toEqual([]);
    const span = prefillSpan(cut, [], { at: HOME, radiusKm: circle.radiusKm });
    expect(span?.source).toBe("home");
    // 3.3 km out is still inside the widened circle: the leave and return are read there.
    expect(span!.fromMs).toBe(T0 + 63 * MIN);
    expect(span!.untilMs).toBe(T0 + 146 * MIN);
  });

  it("a zone elsewhere neither cuts home nor widens the circle", () => {
    expect(homeCircle(HOME, [{ lat: 50, lon: 8, radiusM: 500 }])).toEqual({
      radiusKm: 1.5,
      cut: false,
    });
  });

  it("picks the outing that holds the tapped moment over the longer one", () => {
    const fixes = [...ride(0), ...ride(300).map((f) => ({ ...f, lat: f.lat * 1 }))];
    const around = T0 + 400 * MIN;
    expect(prefillSpan(fixes, [], { at: HOME, radiusKm: 1.5 }, around)).toEqual({
      fromMs: T0 + 361 * MIN,
      untilMs: T0 + 480 * MIN,
      source: "home",
    });
  });

  it("'bis nach Hause' ends at the first fix back home after the start", () => {
    expect(homeReturnAfter(ride(), HOME, 1.5, T0 + 90 * MIN)).toBe(T0 + 180 * MIN);
    expect(homeReturnAfter(ride().slice(0, 40), HOME, 1.5, T0 + 90 * MIN)).toBeNull();
  });
});

describe("tour from track — same-day outing finder", () => {
  it("finds every outing from home and back, in time order", () => {
    const outings = findOutings([...ride(0), ...ride(300)], HOME, 1.5);
    expect(outings.map((o) => [o.fromMs, o.untilMs])).toEqual([
      [T0 + 61 * MIN, T0 + 180 * MIN],
      [T0 + 361 * MIN, T0 + 480 * MIN],
    ]);
    expect(outings[0].farthestKm).toBeGreaterThan(30);
  });

  it("lists no outing for a day that starts away or ends away", () => {
    const startsAway = ride().slice(5);
    const endsAway = ride().slice(0, 50);
    expect(findOutings(startsAway, HOME, 1.5)).toEqual([]);
    expect(findOutings(endsAway, HOME, 1.5)).toEqual([]);
  });

  it("a walk round the block is no outing", () => {
    const walk = [at(0, 0), at(10, 0.02), at(20, 0.03), at(40, 0)];
    expect(findOutings(walk, HOME, 1.5)).toEqual([]);
  });
});

describe("tour from track — longest standstill fallback", () => {
  const fixes = [at(0, 1), at(600, 1.5)];

  it("without home, the ride lies between the two longest standstills", () => {
    const stops = [
      { fromMs: T0, untilMs: T0 + 120 * MIN },
      { fromMs: T0 + 200 * MIN, untilMs: T0 + 215 * MIN },
      { fromMs: T0 + 480 * MIN, untilMs: T0 + 600 * MIN },
    ];
    expect(prefillSpan(fixes, stops, null)).toEqual({
      fromMs: T0 + 120 * MIN,
      untilMs: T0 + 480 * MIN,
      source: "standstill",
    });
  });

  it("with one standstill, the side the tapped moment lies on", () => {
    const stops = [{ fromMs: T0 + 100 * MIN, untilMs: T0 + 200 * MIN }];
    expect(standstillSpan(fixes, stops, T0 + 50 * MIN)).toEqual({
      fromMs: T0,
      untilMs: T0 + 100 * MIN,
      source: "standstill",
    });
    expect(standstillSpan(fixes, stops)).toMatchObject({ fromMs: T0 + 200 * MIN });
  });

  it("with none, the whole recording; with no fix, nothing", () => {
    expect(standstillSpan(fixes, [])).toEqual({
      fromMs: T0,
      untilMs: T0 + 600 * MIN,
      source: "day",
    });
    expect(prefillSpan([], [], null)).toBeNull();
  });
});
