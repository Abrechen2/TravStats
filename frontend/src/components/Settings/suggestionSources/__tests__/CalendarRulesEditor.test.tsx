import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../../hooks/useTranslation", () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: "de" } }),
}));
const api = vi.hoisted(() => ({ rules: vi.fn(), saveRules: vi.fn() }));
vi.mock("../../../../lib/api/calendarSources", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../lib/api/calendarSources")>()),
  calendarSourcesApi: api,
}));
vi.mock("../../../../lib/api/dawarichStays", () => ({
  dawarichStaysApi: { choices: vi.fn(async () => ({ places: [], trips: [] })) },
}));

import CalendarRulesEditor from "../CalendarRulesEditor";
import { usePurposeCatalogueStore } from "../../../../store/purposeCatalogueStore";

const SOURCE = {
  id: "s1",
  label: "Arbeit",
  kind: "ics" as const,
  enabled: true,
  icsHost: "x",
  caldavUrl: null,
  caldavUsername: null,
  credentialSet: true,
  collections: [],
  lastStatus: null,
  lastErrorCode: null,
  lastCheckedAt: null,
};
const rule = (token: string) => ({
  kind: "keyword" as const,
  sourceId: null,
  token,
  matchMode: "contains" as const,
  purpose: "business" as const,
  nameTemplate: null,
  placeId: null,
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("CalendarRulesEditor", () => {
  it("saves the list in the order shown, after moving a rule up", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    api.rules.mockResolvedValue([rule("WAR"), rule("IBN")]);
    api.saveRules.mockImplementation(async (r) => r);
    render(<CalendarRulesEditor sources={[SOURCE]} disabled={false} />);
    await screen.findAllByTestId("calendar-rule");
    await userEvent.click(screen.getAllByText("suggestionSources:rules.up")[1]);
    await userEvent.click(screen.getByText("suggestionSources:rules.save"));
    await waitFor(() => expect(api.saveRules).toHaveBeenCalledWith([rule("IBN"), rule("WAR")]));
    expect(await screen.findByText("suggestionSources:rules.saved")).toBeTruthy();
  });

  it("offers the account's own purposes and saves a custom one with its base group", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const state = usePurposeCatalogueStore.getState();
    usePurposeCatalogueStore.setState({
      catalogue: {
        ...state.catalogue,
        custom: [
          {
            key: "custom:p1",
            id: "p1",
            name: "Projektbesuch",
            nameEn: null,
            kind: "business",
            color: "#123456",
            icon: "briefcase",
            archived: false,
            usage: 0,
          },
        ],
      },
      loaded: true,
      failed: false,
    });
    api.rules.mockResolvedValue([rule("PRJ")]);
    api.saveRules.mockImplementation(async (r) => r);
    render(<CalendarRulesEditor sources={[SOURCE]} disabled={false} />);
    await screen.findAllByTestId("calendar-rule");
    await userEvent.selectOptions(screen.getByLabelText("purpose:field.legend"), "custom:p1");
    await userEvent.click(screen.getByText("suggestionSources:rules.save"));
    await waitFor(() =>
      expect(api.saveRules).toHaveBeenCalledWith([
        { ...rule("PRJ"), purpose: "business", purposeKey: "custom:p1" },
      ])
    );
  });

  it("says when the rule limit is reached", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    api.rules.mockResolvedValue([rule("WAR")]);
    api.saveRules.mockRejectedValue({ response: { data: { code: "CALENDAR_RULE_LIMIT" } } });
    render(<CalendarRulesEditor sources={[SOURCE]} disabled={false} />);
    await screen.findAllByTestId("calendar-rule");
    await userEvent.click(screen.getByText("suggestionSources:rules.save"));
    expect(await screen.findByText("suggestionSources:rules.limit")).toBeTruthy();
  });

  it("lists a CalDAV source's collections for a calendar rule and saves the pick", async () => {
    const caldav = {
      ...SOURCE,
      kind: "caldav" as const,
      collections: [
        { href: "h1", name: "Arbeit" },
        { href: "h2", name: "Privat" },
      ],
    };
    api.rules.mockResolvedValue([
      { ...rule(""), kind: "calendar", sourceId: "s1", token: null, collection: null },
    ]);
    api.saveRules.mockImplementation(async (r) => r);
    render(<CalendarRulesEditor sources={[caldav]} disabled={false} />);
    await screen.findAllByTestId("calendar-rule");
    await userEvent.selectOptions(
      screen.getByLabelText("suggestionSources:rules.collection"),
      "h1"
    );
    await userEvent.click(screen.getByText("suggestionSources:rules.save"));
    await waitFor(() =>
      expect(api.saveRules).toHaveBeenCalledWith([expect.objectContaining({ collection: "h1" })])
    );
  });

  it("offers no collection choice for an ICS source", async () => {
    api.rules.mockResolvedValue([{ ...rule(""), kind: "calendar", sourceId: "s1", token: null }]);
    render(<CalendarRulesEditor sources={[SOURCE]} disabled={false} />);
    await screen.findAllByTestId("calendar-rule");
    expect(screen.queryByLabelText("suggestionSources:rules.collection")).toBeNull();
  });
});
