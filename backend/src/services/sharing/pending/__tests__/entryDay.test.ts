import { describe, expect, it } from "@jest/globals";

import { entryDayOf } from "../entryDay";

describe("entryDayOf — the day a pending create lands on (forgejo#469)", () => {
  it("takes the earliest date among the facts, Date or ISO string", () => {
    expect(
      entryDayOf({
        arrival: new Date("2006-06-12T09:00:00Z"),
        departure: "2006-06-11T08:00:00.000Z",
        seat: "12A",
      })
    ).toBe("2006-06-11");
  });

  it("is null when no fact is a date", () => {
    expect(entryDayOf({ operator: "X", seat: "12A", n: 3 })).toBeNull();
  });
});
