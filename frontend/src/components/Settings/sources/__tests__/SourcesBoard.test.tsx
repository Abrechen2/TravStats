import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { SourcesBoard } from "../SourcesOverview";
import type { SourcesFacts } from "../sourcesModel";
import { calendarSource, readyFacts } from "./sourcesFixtures";

const renderBoard = (facts: SourcesFacts) =>
  render(
    <MemoryRouter>
      <SourcesBoard facts={facts} onSetup={() => undefined} />
    </MemoryRouter>
  );

describe("SourcesBoard", () => {
  afterEach(cleanup);

  it("draws three columns, source → rule → outcome", () => {
    renderBoard(readyFacts());
    const headings = screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent);
    expect(headings).toEqual([
      "sources:column.sources",
      "→ sources:column.rules",
      "→ sources:column.outcomes",
    ]);
  });

  it("a ready card: its sentence, the privacy line, the wiki and the link to its setting", () => {
    renderBoard(readyFacts());
    const card = screen.getByTestId("source-card-calendar");
    expect(card.dataset.state).toBe("ready");
    expect(within(card).getByText("sources:ready.calendar")).toBeInTheDocument();
    expect(within(card).getByText("sources:privacy.calendar")).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: "sources:open" })).toHaveAttribute(
      "href",
      "/settings/quellen#ttCalendar"
    );
    expect(within(card).getByRole("link", { name: "sources:wiki" })).toHaveAttribute(
      "href",
      "https://travstats.de/docs/sources-and-automation/"
    );
  });

  it("an idle card says why and links to the fix", () => {
    renderBoard({
      ...readyFacts(),
      calendar: { ok: true, value: { sources: [], blocked: null, geocodeLocations: false } },
    });
    const card = screen.getByTestId("source-card-calendar");
    expect(card.dataset.state).toBe("idle");
    expect(within(card).getByText("sources:reason.calendar.none")).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: "sources:fix" })).toBeInTheDocument();
  });

  it("an error stays visible as an alert, not as a grey caption", () => {
    renderBoard({
      ...readyFacts(),
      calendar: {
        ok: true,
        value: {
          sources: [calendarSource({ lastStatus: "unreachable" })],
          blocked: null,
          geocodeLocations: false,
        },
      },
      mail: { ok: false },
    });
    const calendar = screen.getByTestId("source-card-calendar");
    expect(calendar.dataset.state).toBe("error");
    expect(within(calendar).getByRole("alert")).toHaveTextContent(
      "suggestionSources:calendar.failure.kind.unreachable"
    );
    const mail = screen.getByTestId("source-card-mail");
    expect(mail.dataset.state).toBe("unknown");
    expect(within(mail).getByRole("alert")).toHaveTextContent("sources:reason.unreadable");
  });
});
