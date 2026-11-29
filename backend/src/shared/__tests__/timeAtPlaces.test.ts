import {
  abstainReason,
  attribute,
  deriveSessions,
  splitPiecesByDay,
  allocateOnce,
  MAX_GAP_MS,
  type Candidates,
  type DerivedSession,
  type Fix,
} from "../timeAtPlaces";

const MIN = 60_000;
const T0 = Date.parse("2026-06-10T07:00:00Z");
const OFFICE = { lat: 52.52, lon: 13.405 };
const metresNorth = (p: { lat: number; lon: number }, m: number) => ({
  lat: p.lat + m / 111_195,
  lon: p.lon,
});

/** Fixes every `stepMin` minutes over `[fromMin, untilMin]` at `at`. */
function run(
  at: { lat: number; lon: number },
  fromMin: number,
  untilMin: number,
  stepMin = 2,
  acc = 10
): Fix[] {
  const out: Fix[] = [];
  for (let m = fromMin; m <= untilMin; m += stepMin)
    out.push({ tMs: T0 + m * MIN, ...at, accuracyM: acc });
  return out;
}

const none: Candidates = { corrections: [], visits: [], stays: [], fixedPlaces: [], trips: [] };

describe("dwell sessions", () => {
  it("a 30-minute stay with a fix every two minutes is one session measured 30 minutes", () => {
    const [s, ...rest] = deriveSessions([run(OFFICE, 0, 30)]);
    expect(rest).toHaveLength(0);
    expect(s.measuredMs).toBe(30 * MIN);
    expect(s.fixCount).toBe(16);
  });

  it("a pass-by shorter than 15 minutes or with fewer than 3 fixes is no session", () => {
    expect(deriveSessions([run(OFFICE, 0, 10)])).toHaveLength(0);
    expect(deriveSessions([[run(OFFICE, 0, 0)[0], run(OFFICE, 20, 20)[0]]])).toHaveLength(0);
  });

  it("a gap over 10 minutes splits the measured time but the session keeps its identity", () => {
    const sessions = deriveSessions([run(OFFICE, 0, 30), run(OFFICE, 60, 90)]);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].untilMs - sessions[0].fromMs).toBe(90 * MIN);
    expect(sessions[0].measuredMs).toBe(60 * MIN);
    expect(sessions[0].pieces).toHaveLength(2);
  });

  it("a gap of exactly MAX_GAP_MS is still measured", () => {
    const fixes = [0, 10, 20, 30].map((m) => ({ tMs: T0 + m * MIN, ...OFFICE, accuracyM: 5 }));
    expect(MAX_GAP_MS).toBe(10 * MIN);
    expect(deriveSessions([fixes])[0].measuredMs).toBe(30 * MIN);
  });

  it("a silence the privacy cut left is never joined over", () => {
    const sessions = deriveSessions([run(OFFICE, 0, 30), run(OFFICE, 60, 90)], [T0 + 45 * MIN]);
    expect(sessions).toHaveLength(2);
  });

  it("an overnight stay stays one session across midnight and splits into two local days", () => {
    const home = { lat: 48.137, lon: 11.575 };
    const start = Date.parse("2026-06-10T20:00:00Z"); // 22:00 in Berlin
    const fixes: Fix[] = [];
    for (let m = 0; m <= 9 * 60; m += 5)
      fixes.push({ tMs: start + m * MIN, ...home, accuracyM: 8 });
    const [s, ...rest] = deriveSessions([fixes]);
    expect(rest).toHaveLength(0);
    const days = splitPiecesByDay(s.pieces, "Europe/Berlin");
    expect(days.get("2026-06-10")).toBe(2 * 60 * MIN);
    expect(days.get("2026-06-11")).toBe(7 * 60 * MIN);
  });

  it("fixes coarser than 100 m cannot establish a session", () => {
    expect(deriveSessions([run(OFFICE, 0, 30, 2, 500)])).toHaveLength(0);
  });

  it("an accurate-enough fix 80 m off stays inside thanks to its accuracy", () => {
    const fixes = run(OFFICE, 0, 30);
    fixes[5] = { ...fixes[5], ...metresNorth(OFFICE, 80), accuracyM: 40 };
    expect(deriveSessions([fixes])).toHaveLength(1);
  });

  it("exit hysteresis: one jittery fix 200 m away does not end the session", () => {
    const fixes = run(OFFICE, 0, 40);
    fixes[8] = { ...fixes[8], ...metresNorth(OFFICE, 200) };
    const sessions = deriveSessions([fixes]);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].measuredMs).toBe(40 * MIN);
  });

  it("leaving for good (two fixes, two minutes outside) ends the session there", () => {
    const away = metresNorth(OFFICE, 2000);
    const sessions = deriveSessions([[...run(OFFICE, 0, 30), ...run(away, 32, 60)]]);
    expect(sessions).toHaveLength(2);
    expect(sessions[0].untilMs).toBe(T0 + 30 * MIN);
    expect(sessions[1].fromMs).toBe(T0 + 32 * MIN);
  });

  it("each instant is allocated once when two streams overlap", () => {
    const a = {
      fromMs: 0,
      untilMs: 100,
      pieces: [[0, 100]] as [number, number][],
      measuredMs: 100,
    };
    const b = {
      fromMs: 50,
      untilMs: 150,
      pieces: [[50, 150]] as [number, number][],
      measuredMs: 100,
    };
    const [x, y] = allocateOnce([a, b]);
    expect(x.untilMs).toBe(100);
    expect(y.fromMs).toBe(100);
    expect(y.measuredMs).toBe(50);
  });
});

describe("attribution precedence", () => {
  const session: DerivedSession = {
    fromMs: T0,
    untilMs: T0 + 60 * MIN,
    ...OFFICE,
    pieces: [[T0, T0 + 60 * MIN]],
    measuredMs: 60 * MIN,
    fixCount: 30,
    medianAccuracyM: 10,
  };
  const office = {
    id: "fp1",
    category: "office" as const,
    name: "Büro",
    ...OFFICE,
    radiusM: 75,
    zone: "Europe/Berlin",
    validFrom: null,
    validUntil: null,
  };
  const stay = {
    stayId: "s1",
    fromMs: T0 - 3600_000,
    untilMs: T0 + 86_400_000,
    ...OFFICE,
    radiusM: 150,
    name: "Hotel",
    purpose: "business",
    purposeKey: null,
  };
  const visit = {
    id: "v1",
    placeId: "p1",
    atMs: T0 + 10 * MIN,
    ...OFFICE,
    name: "Café",
    purpose: "private",
    purposeKey: "builtin:leisure",
  };

  it("unnamed when nothing matches", () => {
    expect(attribute(session, none).tier).toBe("unnamed");
  });

  it("a fixed place wins over unnamed; office presence alone sets no purpose, even on a business trip", () => {
    const a = attribute(session, {
      ...none,
      fixedPlaces: [office],
      trips: [{ id: "t1", fromMs: T0 - 1, untilMs: T0 + 1e9, category: "business" }],
    });
    expect(a.tier).toBe("fixedPlace");
    expect(a.category).toBe("office");
    expect(a.purpose).toBeNull();
    expect(a.tripId).toBe("t1");
  });

  it("a fixed place outside its validity dates does not match", () => {
    const a = attribute(session, {
      ...none,
      fixedPlaces: [{ ...office, validUntil: "2026-06-01" }],
    });
    expect(a.tier).toBe("unnamed");
  });

  it("a lodging stay wins over a fixed place and carries its purpose", () => {
    const a = attribute(session, { ...none, fixedPlaces: [office], stays: [stay] });
    expect(a.tier).toBe("lodging");
    expect(a.purpose).toBe("business");
  });

  it("a matched visit wins over the fixed place and carries its own purpose", () => {
    const a = attribute(session, { ...none, fixedPlaces: [office], visits: [visit] });
    expect(a.tier).toBe("visit");
    expect(a.purpose).toBe("private");
    expect(a.purposeKey).toBe("builtin:leisure");
  });

  it("two visits of one place with different purposes make it mixed", () => {
    const a = attribute(session, {
      ...none,
      visits: [visit, { ...visit, id: "v2", purpose: "business", purposeKey: null }],
    });
    expect(a.purpose).toBe("mixed");
  });

  it("a visit too far away in time does not match", () => {
    const a = attribute(session, { ...none, visits: [{ ...visit, atMs: T0 + 5 * 3600_000 }] });
    expect(a.tier).toBe("unnamed");
  });

  it("an explicit correction wins over everything", () => {
    const a = attribute(session, {
      ...none,
      fixedPlaces: [office],
      visits: [visit],
      stays: [stay],
      corrections: [{ fromMs: T0, untilMs: T0 + 60 * MIN, label: "Arzt" }],
    });
    expect(a.tier).toBe("explicit");
    expect(a.label).toBe("Arzt");
  });

  it("two different fixed places equally near leave the session unresolved", () => {
    const a = attribute(session, {
      ...none,
      fixedPlaces: [office, { ...office, id: "fp2", name: "Kunde", category: "customer" }],
    });
    expect(a.tier).toBe("unnamed");
    expect(a.conflict).toBe(true);
  });

  it("a visit and a stay equally near are equally plausible: unresolved (codex P2)", () => {
    const a = attribute(session, { ...none, visits: [visit], stays: [stay] });
    expect(a.conflict).toBe(true);
    expect(a.tier).toBe("unnamed");
  });

  it("a second visit of the same place does not hide an equally near other place (codex P2)", () => {
    const a = attribute(session, {
      ...none,
      visits: [visit, { ...visit, id: "v2" }, { ...visit, id: "v3", placeId: "p2", name: "Bar" }],
    });
    expect(a.conflict).toBe(true);
  });

  it("a trip's category annotates a visit without its own purpose", () => {
    const a = attribute(session, {
      ...none,
      visits: [{ ...visit, purpose: null, purposeKey: null }],
      trips: [{ id: "t1", fromMs: T0 - 1, untilMs: T0 + 1e9, category: "vacation" }],
    });
    expect(a.purpose).toBe("private");
    expect(a.purposeSource).toBe("trip");
  });
});

describe("DST day split", () => {
  it("the spring-forward day in Berlin holds 23 hours", () => {
    const from = Date.parse("2026-03-28T23:00:00Z"); // 00:00 CET
    const until = Date.parse("2026-03-29T22:00:00Z"); // 00:00 CEST next day
    const days = splitPiecesByDay([[from, until]], "Europe/Berlin");
    expect([...days.keys()]).toEqual(["2026-03-29"]);
    expect(days.get("2026-03-29")).toBe(23 * 3600_000);
  });

  it("the fall-back day in Berlin holds 25 hours", () => {
    const from = Date.parse("2026-10-24T22:00:00Z");
    const until = Date.parse("2026-10-25T23:00:00Z");
    expect(splitPiecesByDay([[from, until]], "Europe/Berlin").get("2026-10-25")).toBe(
      25 * 3600_000
    );
  });
});

describe("abstention", () => {
  it("no measured day abstains as noData, never 0", () => {
    expect(abstainReason({ measuredDays: 0, totalDays: 30 })).toBe("noData");
  });
  it("too few measured days abstain as thinCoverage", () => {
    expect(abstainReason({ measuredDays: 3, totalDays: 30 })).toBe("thinCoverage");
  });
  it("enough measured days show the figure", () => {
    expect(abstainReason({ measuredDays: 212, totalDays: 230 })).toBeNull();
  });
});
