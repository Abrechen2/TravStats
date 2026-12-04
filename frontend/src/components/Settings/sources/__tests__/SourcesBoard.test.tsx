import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import * as sourcesApi from "../../../../lib/api/sources";
import SourcesOverview, { SourcesBoard } from "../SourcesOverview";
import type { SourcesFacts } from "../sourcesModel";
import { SOURCE_EDGES } from "../../../../shared/sourcesBoard";
import { overview, readyFacts } from "./sourcesFixtures";

const renderBoard = (facts: SourcesFacts) =>
  render(
    <MemoryRouter>
      <SourcesBoard facts={facts} onSetup={() => undefined} />
    </MemoryRouter>
  );

describe("SourcesBoard", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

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
      "https://travstats.de/docs/sources-and-automation/sources/#calendar"
    );
  });

  it("an idle card says the server's reason and links to the fix", () => {
    renderBoard(
      readyFacts({
        overview: overview({ calendar: { state: "idle", code: "reason.calendar.none" } }),
      })
    );
    const card = screen.getByTestId("source-card-calendar");
    expect(card.dataset.state).toBe("idle");
    expect(within(card).getByText("sources:reason.calendar.none")).toBeInTheDocument();
    expect(within(card).getByRole("link", { name: "sources:fix" })).toBeInTheDocument();
  });

  it("an error stays visible as an alert, with the source's stored times", () => {
    renderBoard(
      readyFacts({
        overview: overview({
          calendar: {
            state: "error",
            code: "error.calendar",
            values: { kind: "unreachable" },
            lastErrorAt: "2026-12-01T08:00:00.000Z",
          },
          mail: { state: "unknown", code: "reason.unreadable" },
        }),
      })
    );
    const calendar = screen.getByTestId("source-card-calendar");
    expect(within(calendar).getByRole("alert")).toHaveTextContent(
      "suggestionSources:calendar.failure.kind.unreachable"
    );
    expect(within(calendar).getByTestId("source-card-calendar-times")).toHaveTextContent(
      "sources:lastError"
    );
    const mail = screen.getByTestId("source-card-mail");
    expect(within(mail).getByRole("alert")).toHaveTextContent("sources:reason.unreadable");
  });

  it("a demo card says it is not available in the demo, not unknown, and offers no fix", () => {
    renderBoard(
      readyFacts({
        overview: overview({
          calendar: { state: "demo", code: "reason.demo", fix: null },
        }),
      })
    );
    const card = screen.getByTestId("source-card-calendar");
    expect(card.dataset.state).toBe("demo");
    expect(within(card).getByText("sources:state.demo")).toBeInTheDocument();
    expect(within(card).getByText("sources:reason.demo")).toBeInTheDocument();
    expect(within(card).queryByRole("alert")).toBeNull();
    expect(within(card).queryByRole("link", { name: "sources:fix" })).toBeNull();
  });

  it("draws one arrow per dependency, lit only when both ends are active, hidden below lg", () => {
    renderBoard(
      readyFacts({
        overview: overview({ calendarRules: { state: "idle", code: "reason.rules.none" } }),
      })
    );
    const svg = screen.getByTestId("sources-arrows");
    expect(svg.getAttribute("class")).toContain("hidden");
    expect(svg.getAttribute("class")).toContain("lg:block");
    const paths = svg.querySelectorAll("path[data-edge]");
    expect(paths).toHaveLength(SOURCE_EDGES.length);
    const lit = (edge: string) =>
      svg.querySelector(`path[data-edge="${edge}"]`)?.getAttribute("data-lit");
    expect(lit("calendar->calendarRules")).toBe("false");
    expect(lit("calendarRules->tripSuggestions")).toBe("false");
    expect(lit("plugins->pluginEvidence")).toBe("true");
  });

  it("reads the whole board in ONE call, and says so when it fails", async () => {
    const spy = vi.spyOn(sourcesApi, "fetchSourcesOverview").mockRejectedValue(new Error("500"));
    render(
      <MemoryRouter>
        <SourcesOverview />
      </MemoryRouter>
    );
    expect(await screen.findByTestId("sources-board-failed")).toHaveTextContent(
      "sources:boardFailed"
    );
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("draws the server's cards once the one call answers", async () => {
    vi.spyOn(sourcesApi, "fetchSourcesOverview").mockResolvedValue(overview());
    render(
      <MemoryRouter>
        <SourcesOverview />
      </MemoryRouter>
    );
    await waitFor(() => expect(screen.getAllByTestId(/^source-card-[a-zA-Z]+$/)).toHaveLength(14));
  });
});
