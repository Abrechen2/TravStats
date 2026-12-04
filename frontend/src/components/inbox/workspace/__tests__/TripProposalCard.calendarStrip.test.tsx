import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { germanUseTranslation } from "../../../../__tests__/helpers/germanT";
import type { TripSuggestion } from "../../../../types/tripSuggestion";

vi.mock("../../../../hooks/useTranslation", () => ({
  useTranslation: () => germanUseTranslation(),
}));

import TripProposalCard from "../TripProposalCard";
import { monthCounts } from "../SourcePanel";
import { inChunks } from "../BulkActions";

/**
 * Owner 2026-12-05: a calendar-backed card shows its days as a strip — events and the entries it
 * attaches per day — instead of "7 Kalendertermine Kunden"; and the buttons say what they do.
 */
const card: TripSuggestion = {
  id: "assign:t1:abc",
  kind: "assign",
  startDay: "2024-07-04",
  endDay: "2024-07-05",
  nights: 1,
  planned: false,
  destination: null,
  signals: [],
  zoneUnknown: 0,
  trip: { id: "t1", name: "Dienstreise Denzlingen", startDay: "2024-07-04", endDay: "2024-07-05" },
  members: [
    {
      key: "place:p1",
      domain: "place",
      id: "p1",
      label: "Werk Denzlingen",
      startDay: "2024-07-05",
      endDay: "2024-07-05",
      planned: false,
    },
  ],
  evidence: { calendar: 2, plugin: 0 },
  calendarDays: [
    { day: "2024-07-03", events: [], more: 0, visits: [] },
    {
      day: "2024-07-04",
      events: [{ title: "Anreise", calendar: "Kunden", allDay: true, from: null, until: null }],
      more: 0,
      visits: [],
    },
    {
      day: "2024-07-05",
      events: [
        {
          title: "Wartung Linie 2",
          calendar: "Kunden",
          allDay: false,
          from: "09:00",
          until: "11:30",
        },
      ],
      more: 3,
      visits: [{ key: "place:p1", domain: "place", label: "Werk Denzlingen" }],
    },
    { day: "2024-07-06", events: [], more: 0, visits: [] },
  ],
};

const renderCard = (s: TripSuggestion) =>
  render(
    <MemoryRouter>
      <TripProposalCard suggestion={s} busy={false} act={vi.fn()} />
    </MemoryRouter>
  );

describe("TripProposalCard — calendar strip and button copy", () => {
  it("draws one column per day with that day's events and the entry it would attach", () => {
    renderCard(card);
    const days = screen.getAllByTestId("trip-calendar-day");
    expect(days).toHaveLength(4);
    expect(within(days[1]).getByText(/Anreise/)).toBeInTheDocument();
    expect(within(days[1]).getByText(/ganztägig/)).toBeInTheDocument();
    expect(within(days[2]).getByText(/Wartung Linie 2/)).toBeInTheDocument();
    expect(within(days[2]).getByText("+3 weitere")).toBeInTheDocument();
    expect(within(days[2]).getByText("Werk Denzlingen")).toBeInTheDocument();
    expect(within(days[0]).queryAllByRole("listitem")).toHaveLength(0);
  });

  it("draws no strip for a card without calendar days", () => {
    renderCard({ ...card, calendarDays: undefined });
    expect(screen.queryByTestId("trip-calendar-strip")).toBeNull();
  });

  it("names the consequence: the dismiss says it is not asked again, the editor's button only closes it", () => {
    renderCard(card);
    const dismiss = screen.getByRole("button", { name: "Nicht zuordnen – nicht mehr fragen" });
    expect(dismiss).toHaveAccessibleDescription(
      "Diese Tage werden nicht mehr vorgeschlagen, erst wieder bei doppelt so langem Zeitraum."
    );
    expect(screen.getByRole("button", { name: "Bearbeiten schließen" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Abbrechen" })).toBeNull();
    expect(screen.queryByText("Gehört nicht zu dieser Reise")).toBeNull();
  });

  it("calls a place-visit proposal an Ortsbesuch, never a bare Besuch", () => {
    renderCard({ ...card, kind: "place_visit", place: { id: "pl", name: "Dom" }, members: [] });
    expect(
      screen.getByRole("button", { name: "Kein Ortsbesuch – nicht mehr fragen" })
    ).toBeInTheDocument();
  });
});

describe("monthCounts", () => {
  it("groups the loaded suggestions by month, newest first", () => {
    expect(monthCounts(["2024-07-04", "2024-06-01", "2024-07-20"])).toEqual([
      ["2024-07", 2],
      ["2024-06", 1],
    ]);
  });
});

describe("inChunks — bulk and undo requests stay within the server's 200", () => {
  it("cuts 401 ids into 200, 200 and 1", () => {
    const ids = Array.from({ length: 401 }, (_, i) => `s${i}`);
    expect(inChunks(ids).map((c) => c.length)).toEqual([200, 200, 1]);
  });
});
