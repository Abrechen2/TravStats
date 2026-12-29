import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

import { BusFormDetails } from "../../bus/BusFormDetails";
import { CruiseMetaSection } from "../../Cruise/CruiseFormSections";
import { StayEditorTripSection } from "../../lodging/StayEditorTripSection";
import type { Trip } from "../../../types";

/** forgejo#469: the trip pickers of the bus, cruise and stay forms warn on a far trip. */

vi.mock("../../../hooks/useTranslation", () => ({
  useTranslation: () => ({
    t: (k: string, o?: Record<string, unknown>) => (o ? `${k} ${JSON.stringify(o)}` : k),
    i18n: { language: "de" },
  }),
}));

vi.mock("../../CompanionPicker", () => ({ default: () => null }));

vi.mock("../../../hooks/useRecentCurrencies", () => ({ useRecentCurrencies: () => [] }));

const march = {
  id: "t1",
  name: "Frühling",
  startDate: "2026-03-04T00:00:00.000Z",
  endDate: "2026-03-08T00:00:00.000Z",
} as unknown as Trip;
const WARNING = 'trips:farFromEntry {"days":14}';
const noop = vi.fn();

const renderers: Record<string, (day: string) => JSX.Element> = {
  stay: (day) => (
    <StayEditorTripSection
      trips={[march]}
      tripId="t1"
      onTripChange={noop}
      preselect={false}
      checkIn={day}
      inputClassName=""
      t={(k) => k}
    />
  ),
  cruise: (day) => (
    <CruiseMetaSection
      fields={{ tripId: "t1", startDate: day, tags: [], companions: [], notes: "" } as never}
      set={noop}
      trips={[march]}
      onPickTrip={noop}
    />
  ),
  bus: (day) => (
    <BusFormDetails
      draft={
        new Proxy(
          { tripId: "t1", departureLocal: `${day}T08:00`, companions: [], tags: [] } as Record<
            string,
            unknown
          >,
          {
            get: (o, k) => (k in o ? o[k as string] : ""),
          }
        ) as never
      }
      set={noop}
      fareClasses={[]}
      trips={[march]}
      pickTrip={noop}
      errorFor={() => null as never}
    />
  ),
};

describe.each(Object.keys(renderers))("%s form trip picker", (name) => {
  it("warns when the chosen trip lies more than 14 days from the entry", () => {
    render(renderers[name]("2006-06-11"));
    expect(screen.getByText(WARNING)).toBeInTheDocument();
  });

  it("is quiet for an entry close to the trip", () => {
    render(renderers[name]("2026-03-12"));
    expect(screen.queryByText(WARNING)).toBeNull();
  });
});
