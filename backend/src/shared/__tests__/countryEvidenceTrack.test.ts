import {
  GROUND_CONTACT_MIN_MS,
  groundContacts,
  groundDwells,
  trackCountriesToReview,
  type TrackFix,
} from "../countryEvidence";

const T0 = Date.parse("2026-07-01T08:00:00Z");
const fix = (min: number, lat: number, lon: number, extra: Partial<TrackFix> = {}): TrackFix => ({
  atMs: T0 + min * 60_000,
  lat,
  lon,
  accuracyM: 15,
  altitudeM: 20,
  speedMps: 0,
  ...extra,
});
/** A fix every 5 minutes for `minutes`, wobbling a few metres around one spot. */
const stay = (minutes: number, lat = -18.91, lon = 47.52, start = 0): TrackFix[] =>
  Array.from({ length: minutes / 5 + 1 }, (_, i) =>
    fix(start + i * 5, lat + (i % 2) * 0.0002, lon)
  );

describe("track ground contact (passport-weltbilanz)", () => {
  it("confirms a track-only country with a 2 h stop on the ground", () => {
    const contacts = groundContacts(stay(120), () => "mg");
    expect(contacts).toEqual([{ code: "MG", day: "2026-07-01", minutes: 120 }]);
  });

  it("does not confirm an overflight: fast, high and kilometres apart", () => {
    const overflight = Array.from({ length: 30 }, (_, i) =>
      fix(i * 4, 10 + i * 0.4, 20 + i * 0.4, { speedMps: 240, altitudeM: 11000 })
    );
    expect(groundDwells(overflight)).toEqual([]);
    expect(groundContacts(overflight, () => "TD")).toEqual([]);
  });

  it("does not confirm a plane parked at cruise altitude reports (altitude breaks the run)", () => {
    const high = stay(120).map((f) => ({ ...f, altitudeM: 10500 }));
    expect(groundDwells(high)).toEqual([]);
  });

  it("does not confirm a stop shorter than an hour", () => {
    expect(groundDwells(stay(GROUND_CONTACT_MIN_MS / 60_000 - 10))).toEqual([]);
  });

  it("lets a coarse fix neither break nor make a dwell", () => {
    const fixes = stay(120);
    fixes.splice(5, 0, fix(26, 0, 0, { accuracyM: 5000 }));
    expect(groundDwells(fixes)).toHaveLength(1);
    expect(
      groundDwells([fix(0, 1, 1, { accuracyM: 5000 }), fix(90, 1, 1, { accuracyM: 5000 })])
    ).toEqual([]);
  });

  it("ends a dwell at a fix that moves away", () => {
    const fixes = [...stay(30), fix(35, -18.0, 47.52), ...stay(30, -18.91, 47.52, 40)];
    expect(groundDwells(fixes)).toEqual([]);
  });

  it("attests every UTC day a dwell across midnight covers", () => {
    const night = Array.from({ length: 31 }, (_, i) => ({
      ...fix(0, -18.91, 47.52),
      atMs: Date.parse("2026-07-01T23:00:00Z") + i * 5 * 60_000,
    }));
    expect(groundContacts(night, () => "MG").map((c) => c.day)).toEqual([
      "2026-07-01",
      "2026-07-02",
    ]);
  });

  it("drops a dwell no country claims", () => {
    expect(groundContacts(stay(120), () => null)).toEqual([]);
  });

  it("lists only the track countries no record confirms", () => {
    const observed = [{ code: "MG" }, { code: "TD" }, { code: "fr" }];
    expect(trackCountriesToReview(observed, ["mg", "FR"])).toEqual([{ code: "TD" }]);
  });
});
