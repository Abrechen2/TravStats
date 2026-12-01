import { statsPurpose, statsPurposeWhere } from "../statsPurpose";
import { applyRecordedOnly, runWithStatsPurpose } from "../../services/provenance/recordedOnly";

describe("statistics purpose", () => {
  it.each([
    ["business", "vacation", "business"],
    ["private", "business", "private"],
    [null, "business", "business"],
    [undefined, "family", "private"],
    ["mixed", "business", null],
    [null, "mixed", null],
    [null, null, null],
    ["builtin:trade_fair", null, "business"],
    ["builtin:education", null, "private"],
  ])("classifies %s with trip %s as %s", (own, trip, expected) => {
    expect(statsPurpose(own, trip)).toBe(expected);
  });
  it.each([
    "Flight",
    "Cruise",
    "TripRoute",
    "LodgingStay",
    "PlaceVisit",
    "RailJourney",
    "BusJourney",
    "FerryJourney",
    "RentalBooking",
  ])("narrows %s before the mocked query executes", (model) => {
    const query = jest.fn();
    runWithStatsPurpose("business", () =>
      query(applyRecordedOnly(model, "findMany", { where: { userId: "owner" } }))
    );
    expect(query).toHaveBeenCalledWith({
      where: { userId: "owner", AND: [statsPurposeWhere("business")] },
    });
  });
  it("narrows nested visits and counts, while leaving writes alone", () => {
    runWithStatsPurpose("private", () => {
      const args = { select: { visits: true, _count: { select: { visits: true } } } };
      expect(applyRecordedOnly("Place", "findMany", args)).toMatchObject({
        select: {
          visits: { where: { AND: [statsPurposeWhere("private")] } },
          _count: { select: { visits: { where: { AND: [statsPurposeWhere("private")] } } } },
        },
      });
      expect(applyRecordedOnly("Flight", "update", args)).toBe(args);
    });
  });
  it("filters domains without own purpose through the trip", () => {
    runWithStatsPurpose("business", () => {
      expect(applyRecordedOnly("TripExpense", "count", {})).toEqual({
        where: { AND: [statsPurposeWhere("business", false)] },
      });
    });
  });
});

it("filters trip photos and excludes unclassified GPS evidence at query level", () => {
  runWithStatsPurpose("private", () => {
    expect(applyRecordedOnly("TripPhoto", "count", {})).toEqual({
      where: { AND: [statsPurposeWhere("private", false)] },
    });
    expect(applyRecordedOnly("CountryDay", "findMany", {})).toEqual({
      where: { AND: [{ id: { in: [] } }] },
    });
  });
});
