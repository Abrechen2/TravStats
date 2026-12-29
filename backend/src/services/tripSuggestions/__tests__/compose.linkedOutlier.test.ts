import { describe, expect, it } from "@jest/globals";

import { composeSuggestions } from "../compose";
import type { AnsweredProposal } from "../proposals";
import { homeSignature } from "../rejectionMemory";
import { AT, input, ride, stay, trip } from "./fixtures";

/**
 * forgejo#469: one linked entry with a wrong date (a rail journey from 2006 on
 * a March 2026 trip) stretched the trip's window over twenty years, and the
 * trip then won every absence in between — whatever the country. Invented data.
 */

const romeMarch = () => stay("rome-march", AT.ROMA, "2026-03-04", "2026-03-08", "Rom");
const lisbonJanuary = () => [
  stay("lisbon-a", AT.LISBON_HOTEL, "2026-01-10", "2026-01-12", "Lissabon"),
  stay("lisbon-b", AT.LISBON_HOTEL, "2026-01-12", "2026-01-14", "Lissabon"),
];
const wrongYear = () =>
  ride(
    "rail",
    "typo",
    AT.FIRENZE,
    AT.ROMA,
    { day: "2006-06-11", hour: 8 },
    { day: "2006-06-12", hour: 9 },
    { tripId: "t1" }
  );

describe("composeSuggestions — a linked entry far outside the trip's own dates", () => {
  it("does not stretch the window: a trip in March 2026 with a 2006 journey gets no January entry", () => {
    const entries = [{ ...romeMarch(), tripId: "t1" }, wrongYear(), ...lisbonJanuary()];
    const out = composeSuggestions(
      input({ entries, trips: [trip("t1", "2026-03-04", "2026-03-08")] })
    );
    expect(out.filter((p) => p.trip?.id === "t1")).toEqual([]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ kind: "new_trip", startDay: "2026-01-10" });
  });

  it("still widens the trip for an entry five days after its end", () => {
    const entries = [
      { ...romeMarch(), tripId: "t1" },
      stay("rome-late", AT.ROMA, "2026-03-08", "2026-03-13", "Rom", { tripId: "t1" }),
      stay("rome-last", AT.ROMA, "2026-03-13", "2026-03-14", "Rom"),
    ];
    const out = composeSuggestions(
      input({ entries, trips: [trip("t1", "2026-03-04", "2026-03-08")] })
    );
    expect(out).toHaveLength(1);
    // Inside the widened window it is an assign; without the widening it would stretch the trip.
    expect(out[0]).toMatchObject({ kind: "assign", trip: { id: "t1" } });
  });

  it("does not hand a far-away absence to a trip just because the dates overlap", () => {
    const entries = [
      { ...stay("rome-short", AT.ROMA, "2026-03-04", "2026-03-05", "Rom"), tripId: "t1" },
      ride(
        "rail",
        "home",
        AT.ROMA,
        AT.MUNICH_HBF,
        { day: "2026-03-05", hour: 8 },
        { day: "2026-03-05", hour: 19 },
        { tripId: "t1" }
      ),
      stay("lisbon-march-a", AT.LISBON_HOTEL, "2026-03-06", "2026-03-07", "Lissabon"),
      stay("lisbon-march-b", AT.LISBON_HOTEL, "2026-03-07", "2026-03-09", "Lissabon"),
    ];
    const out = composeSuggestions(
      input({ entries, trips: [trip("t1", "2026-03-04", "2026-03-08")] })
    );
    expect(out.filter((p) => p.trip?.id === "t1")).toEqual([]);
    expect(out[0]).toMatchObject({ kind: "new_trip" });
  });

  it("matches by country when the places are far apart but both sides know it", () => {
    const milan = { lat: 45.4642, lon: 9.19 };
    const entries = [
      {
        ...stay("rome-short", AT.ROMA, "2026-03-04", "2026-03-05", "Rom", { country: "IT" }),
        tripId: "t1",
      },
      ride(
        "rail",
        "home",
        AT.ROMA,
        AT.MUNICH_HBF,
        { day: "2026-03-05", hour: 8 },
        { day: "2026-03-05", hour: 19 },
        { tripId: "t1" }
      ),
      stay("milan", milan, "2026-03-06", "2026-03-07", "Mailand", { country: "IT" }),
      stay("milan-b", milan, "2026-03-07", "2026-03-09", "Mailand", { country: "IT" }),
    ];
    const out = composeSuggestions(
      input({ entries, trips: [trip("t1", "2026-03-04", "2026-03-08")] })
    );
    expect(out[0]).toMatchObject({ kind: "assign", trip: { id: "t1" } });
  });

  it("an empty planned trip still gets the entries that fall on its dates", () => {
    const entries = [
      stay("lisbon-a", AT.LISBON_HOTEL, "2026-05-10", "2026-05-12", "Lissabon"),
      stay("lisbon-b", AT.LISBON_HOTEL, "2026-05-12", "2026-05-14", "Lissabon"),
    ];
    const out = composeSuggestions(
      input({ entries, trips: [trip("planned", "2026-05-09", "2026-05-15")] })
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ kind: "assign", trip: { id: "planned" } });
  });
});

describe("composeSuggestions — outliers that only the date rule can catch", () => {
  const lisbonMarch = () => ({
    ...stay("lisbon-march", AT.LISBON_HOTEL, "2026-03-04", "2026-03-08", "Lissabon"),
    tripId: "t1",
  });

  it("does not let a 2006 stay in the same city stretch the trip over January", () => {
    const old = { ...stay("lisbon-2006", AT.LISBON_HOTEL, "2006-06-11", "2006-06-12", "Lissabon") };
    const entries = [lisbonMarch(), { ...old, tripId: "t1" }, ...lisbonJanuary()];
    const out = composeSuggestions(
      input({ entries, trips: [trip("t1", "2026-03-04", "2026-03-08")] })
    );
    expect(out.filter((p) => p.trip?.id === "t1")).toEqual([]);
  });

  it("does not take the wrong-dated entry's neighbours into the trip by shared membership", () => {
    const entries = [
      { ...stay("rome-2006", AT.ROMA, "2006-06-11", "2006-06-12", "Rom"), tripId: "t1" },
      stay("rome-2006-b", AT.ROMA, "2006-06-12", "2006-06-14", "Rom"),
      stay("rome-2006-c", AT.ROMA, "2006-06-14", "2006-06-16", "Rom"),
      romeMarch(),
    ];
    const out = composeSuggestions(
      input({
        entries: entries.map((e) => (e.id === "rome-march" ? { ...e, tripId: "t1" } : e)),
        trips: [trip("t1", "2026-03-04", "2026-03-08")],
      })
    );
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ kind: "new_trip", startDay: "2006-06-11" });
  });

  it("does not count the home end of a ride as the trip's place", () => {
    const entries = [
      { ...romeMarch(), tripId: "t1" },
      ride(
        "rail",
        "home",
        AT.ROMA,
        AT.MUNICH_HBF,
        { day: "2026-03-08", hour: 8 },
        { day: "2026-03-08", hour: 19 },
        { tripId: "t1" }
      ),
      ride(
        "flight",
        "out",
        AT.MUC,
        AT.LIS,
        { day: "2026-03-09", hour: 7 },
        { day: "2026-03-09", hour: 10 }
      ),
      stay("lisbon-x", AT.LISBON_HOTEL, "2026-03-09", "2026-03-11", "Lissabon"),
    ];
    const out = composeSuggestions(
      input({ entries, trips: [trip("t1", "2026-03-04", "2026-03-10")] })
    );
    expect(out.filter((p) => p.trip?.id === "t1")).toEqual([]);
  });
});

describe("rejection memory under a trip with a wrong-dated entry (forgejo#469, point 4)", () => {
  it("keeps a dismissed January proposal quiet, wrongly linked entry or not", () => {
    const first = composeSuggestions(input({ entries: lisbonJanuary() }))[0];
    const answered: AnsweredProposal[] = [
      {
        kind: first.kind,
        fingerprint: first.id,
        targetId: null,
        memberKeys: first.members.map((m) => m.key),
        status: "dismissed",
        startDay: first.startDay,
        endDay: first.endDay,
        homeSignature: homeSignature(AT.MUC),
        decidedDay: "2026-01-20",
        source: "engine",
      },
    ];
    const memory = { today: "2026-12-29", quietDays: 14 };
    const entries = [{ ...romeMarch(), tripId: "t1" }, wrongYear(), ...lisbonJanuary()];
    const out = composeSuggestions(
      input({ entries, trips: [trip("t1", "2026-03-04", "2026-03-08")], answered, memory })
    );
    expect(out).toEqual([]);
  });
});
