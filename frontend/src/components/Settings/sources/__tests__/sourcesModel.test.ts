import { describe, expect, it } from "vitest";
import { SOURCE_CARD_IDS, SOURCE_EDGES } from "../../../../shared/sourcesBoard";
import { boardEdges, orderedCards, reasonLine } from "../sourcesModel";
import { card, overview } from "./sourcesFixtures";

describe("reasonLine", () => {
  it("reads sources:<code> with the server's values", () => {
    expect(reasonLine(card("calendar", { values: { count: 2 } }))).toEqual({
      key: "sources:ready.calendar",
      values: { count: 2 },
    });
    expect(
      reasonLine(card("tripSuggestions", { state: "idle", code: "reason.trips.noPurpose" }))
    ).toEqual({ key: "sources:reason.trips.noPurpose" });
  });

  it("names a calendar failure in the calendar's own words, code before kind", () => {
    const failed = (values: Record<string, string>) =>
      reasonLine(card("calendar", { state: "error", code: "error.calendar", values })).key;
    expect(failed({ kind: "unreachable" })).toBe(
      "suggestionSources:calendar.failure.kind.unreachable"
    );
    expect(failed({ kind: "nonsense" })).toBe("suggestionSources:calendar.failure.unknown");
  });

  it("names a mail error in the mail card's words, an unknown kind as a protocol error", () => {
    const line = (kind: string) =>
      reasonLine(card("mail", { state: "error", code: "error.mail", values: { kind } })).key;
    expect(line("auth_failed")).toBe("mailIntake:errors.auth_failed");
    expect(line("whatever")).toBe("mailIntake:errors.protocol_error");
  });

  it("names a plugin failure by its outcome", () => {
    const key = reasonLine(
      card("plugins", { state: "error", code: "error.plugins", values: { outcome: "timeout" } })
    ).key;
    expect(key.startsWith("suggestionSources:plugins.failure.")).toBe(true);
  });

  it("uses a readiness check's own title, with its count", () => {
    expect(
      reasonLine(
        card("travtrack", {
          state: "idle",
          code: "reason.check",
          values: { checkId: "user.travtrackSilent" },
        })
      )
    ).toEqual({ key: "readiness:checks.userTravtrackSilent.title" });
    expect(
      reasonLine(
        card("placeVisits", {
          state: "idle",
          code: "reason.check",
          values: { checkId: "user.visitScanBacklog", count: 3 },
        })
      ).values
    ).toEqual({ count: 3 });
  });

  it("an unknown check id reads as unreadable, never as raw key text", () => {
    expect(
      reasonLine(card("travtrack", { code: "reason.check", values: { checkId: "user.nope" } })).key
    ).toBe("sources:reason.unreadable");
  });
});

describe("orderedCards", () => {
  it("keeps the shared reading order and never invents a card the server did not send", () => {
    const all = overview();
    const shuffled = { ...all, cards: [...all.cards].reverse().filter((c) => c.id !== "mail") };
    expect(orderedCards(shuffled).map((c) => c.id)).toEqual(
      SOURCE_CARD_IDS.filter((id) => id !== "mail")
    );
  });
});

describe("boardEdges", () => {
  it("every arrow of the dependency table points to a later column", () => {
    const column = new Map(overview().cards.map((c) => [c.id, c.column]));
    const order = ["sources", "rules", "outcomes"];
    for (const e of SOURCE_EDGES) {
      expect(order.indexOf(column.get(e.from)!)).toBeLessThan(order.indexOf(column.get(e.to)!));
    }
  });

  it("is lit when both ends are ready or a note, dark otherwise", () => {
    const edges = boardEdges(
      overview({ mail: { state: "error", code: "error.mail", values: { kind: "timeout" } } }).cards
    );
    const lit = new Map(edges.map((e) => [`${e.from}->${e.to}`, e.lit]));
    expect(lit.get("mail->mailClasses")).toBe(false);
    expect(lit.get("purposes->tripSuggestions")).toBe(true);
    expect(lit.get("calendar->calendarRules")).toBe(true);
  });
});
