import { classifyStay } from "../lodgingCounting";
import { deriveLodgingStatus, deriveTripStatus, tripStatusBounds } from "../statusDerivation";

/**
 * ADR 0004 §6, rule 5: "has it begun / is it past" compares the instant the entry's day begins IN
 * THE ENTRY'S OWN ZONE with now — never the traveller's current zone, never a header. The same
 * truth table runs in `frontend/src/shared/__tests__/statusDerivation.zones.test.ts` (the mirror).
 * The caribbean case of companion#143: a Berlin profile, a stay in San Juan (UTC-4).
 */

const PR = "America/Puerto_Rico";
const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
const stay = { checkIn: day("2026-11-30"), checkOut: day("2026-12-04") };
const none = {
  flights: [],
  cruises: [],
  ownStartDate: null,
  ownEndDate: null,
  zone: "Europe/Berlin",
};

describe("rule 5 — a day begins in the zone of the entry that names it", () => {
  it("a Puerto Rico stay has not begun at 03:30Z on its first day (23:30 the evening before there)", () => {
    const at = new Date("2026-11-30T03:30:00Z");
    const bounds = tripStatusBounds({ ...none, lodgingStays: [{ ...stay, zone: PR }] });

    expect(deriveTripStatus({ ...bounds, now: at })).toBe("planned");
  });

  it("without a zone of its own the stay falls back to the profile zone, as before the rule", () => {
    const at = new Date("2026-11-30T03:30:00Z");
    const bounds = tripStatusBounds({ ...none, lodgingStays: [stay] });

    // Berlin's 30 Nov began at 23:00Z the evening before.
    expect(deriveTripStatus({ ...bounds, now: at })).toBe("in_progress");
  });

  it("a trip's own dates read in the zones they were typed in", () => {
    const bounds = tripStatusBounds({
      ...none,
      ownStartDate: stay.checkIn,
      ownEndDate: stay.checkOut,
      ownStartZone: PR,
      ownEndZone: PR,
    });

    expect(bounds.earliestStart?.toISOString()).toBe("2026-11-30T04:00:00.000Z");
    expect(bounds.latestEnd?.toISOString()).toBe("2026-12-04T04:00:00.000Z");
  });

  it("a cruise reads its first and last port in their own zones", () => {
    const bounds = tripStatusBounds({
      ...none,
      cruises: [
        {
          startDate: stay.checkIn,
          endDate: stay.checkOut,
          startZone: PR,
          endZone: "Europe/Lisbon",
        },
      ],
    });

    expect(bounds.earliestStart?.toISOString()).toBe("2026-11-30T04:00:00.000Z");
    expect(bounds.latestEnd?.toISOString()).toBe("2026-12-04T00:00:00.000Z");
  });

  it("an unknown zone name is not a zone: the profile zone answers", () => {
    const bounds = tripStatusBounds({
      ...none,
      ownStartDate: stay.checkIn,
      ownStartZone: "Mars/Olympus",
    });

    expect(bounds.earliestStart?.toISOString()).toBe("2026-11-29T23:00:00.000Z");
  });
});

describe("rule 5 — a stay's status and its counting use its own zone", () => {
  const derive = (iso: string, zone: string | null) =>
    deriveLodgingStatus({ ...stay, current: "scheduled", now: new Date(iso), zone });

  it("check-in: not begun at 03:30Z in San Juan, begun on the bare anchor", () => {
    expect(derive("2026-11-30T03:30:00Z", PR)).toBe("scheduled");
    expect(derive("2026-11-30T03:30:00Z", null)).toBe("in_progress");
  });

  it("check-out: still under way at 02:00Z on 4 Dec in San Juan (22:00 the 3rd)", () => {
    expect(derive("2026-12-04T02:00:00Z", PR)).toBe("in_progress");
    expect(derive("2026-12-04T02:00:00Z", null)).toBe("completed");
    expect(derive("2026-12-04T04:00:00Z", PR)).toBe("completed");
  });

  it("counting: the stay is planned until its check-out day has begun there", () => {
    const at = new Date("2026-12-04T02:00:00Z");

    expect(classifyStay({ status: "scheduled", ...stay, stayZone: PR }, at)).toBe("planned");
    expect(classifyStay({ status: "scheduled", ...stay }, at)).toBe("visited");
  });

  it("a stored cancellation still wins over any zone", () => {
    expect(derive("2026-12-10T00:00:00Z", PR)).toBe("completed");
    expect(
      deriveLodgingStatus({ ...stay, current: "cancelled", now: new Date("2026-12-10"), zone: PR })
    ).toBe("cancelled");
  });
});

describe("rule 5 — the home zone in force when the day begins (home_zone_spans)", () => {
  const own = { ...none, ownStartDate: day("2026-11-25"), ownEndDate: day("2026-11-25") };

  it("a zone change after the fact leaves an old entry on the zone it began in", () => {
    const homeSpans = [
      { fromAt: null, zone: "Europe/Berlin" },
      { fromAt: "2026-12-01T00:00:00.000Z", zone: "America/New_York" },
    ];
    const bounds = tripStatusBounds({ ...own, zone: "America/New_York", homeSpans });
    // 25 Nov begins 24 Nov 23:00Z in Berlin, 05:00Z in New York.
    expect(bounds.earliestStart?.toISOString()).toBe("2026-11-24T23:00:00.000Z");
  });

  it("a change taking effect between two candidate starts picks a zone that was already in force", () => {
    // UTC-8 until 04:00Z on the 10th, UTC+14 from then: the 10th begins 08:00Z in the old zone
    // and 10:00Z on the 9th in the new one — before the new zone took effect, so the old one holds.
    const homeSpans = [
      { fromAt: null, zone: "Etc/GMT+8" },
      { fromAt: "2026-11-10T04:00:00.000Z", zone: "Pacific/Kiritimati" },
    ];
    const bounds = tripStatusBounds({
      ...none,
      ownStartDate: day("2026-11-10"),
      ownEndDate: day("2026-11-10"),
      zone: "Pacific/Kiritimati",
      homeSpans,
    });
    expect(bounds.earliestStart?.toISOString()).toBe("2026-11-10T08:00:00.000Z");
  });
});
