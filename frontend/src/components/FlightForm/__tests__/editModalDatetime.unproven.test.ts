import { describe, expect, it } from "vitest";

import { editSubmitZones, type EditTimeInputs } from "../editModalDatetime";

/**
 * forgejo#446, finding 4: a seat change on a flight whose time nothing proves must not send the
 * unchanged times. Changing a fold alone is a real time correction.
 */

const inputs: EditTimeInputs = {
  departureDate: "2024-06-17",
  departureTime: "18:20",
  arrivalDate: "2024-06-18",
  arrivalTime: "05:40",
  actualDepartureDate: "",
  actualDepartureTime: "",
  actualArrivalDate: "",
  actualArrivalTime: "",
};
const hydrated = { hydrated: true, depTz: "Europe/Berlin", arrTz: "Asia/Dubai" };

describe("editSubmitZones for a flight with an unproven time", () => {
  it("sends no time while the inputs are untouched", () => {
    expect(editSubmitZones(hydrated, inputs, [inputs], true)).toBeNull();
  });

  it("sends the times once one of them is edited", () => {
    const edited = { ...inputs, departureTime: "18:35" };
    expect(editSubmitZones(hydrated, edited, [inputs], true)).toEqual({
      dep: "Europe/Berlin",
      arr: "Asia/Dubai",
    });
  });

  it("an ordinary flight keeps sending its times (unchanged behaviour)", () => {
    expect(editSubmitZones(hydrated, inputs, [inputs])).toEqual({
      dep: "Europe/Berlin",
      arr: "Asia/Dubai",
    });
  });
});

it.each(["dep", "arr"])("sends a fold-only correction for %s in both directions", (end) => {
  const zones = { ...hydrated, arrTz: "Europe/Paris" };
  const repeated = {
    ...inputs,
    departureDate: "2026-10-25",
    departureTime: "02:30",
    arrivalDate: "2026-10-25",
    arrivalTime: "02:45",
  };
  const later = { [end]: "later" as const };
  for (const [stored, current] of [
    [{}, later],
    [later, {}],
  ]) {
    expect(editSubmitZones(zones, repeated, [repeated], true, { stored, current })).toEqual({
      dep: zones.depTz,
      arr: zones.arrTz,
    });
  }
  expect(
    editSubmitZones(zones, repeated, [repeated], true, { stored: later, current: later })
  ).toBeNull();
});
