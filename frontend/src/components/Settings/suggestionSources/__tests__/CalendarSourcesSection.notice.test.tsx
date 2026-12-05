import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../../hooks/useTranslation", () => ({
  useTranslation: () => ({
    t: (k: string, o?: Record<string, unknown>) => (o ? `${k}${JSON.stringify(o)}` : k),
  }),
}));
vi.mock("../../../../hooks/useIsDemoAccount", () => ({ useIsDemoAccount: () => false }));

const notices = vi.hoisted(() => ({ list: vi.fn(), acknowledge: vi.fn() }));
vi.mock("../../../../lib/api/featureNotices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../lib/api/featureNotices")>()),
  featureNoticesApi: notices,
}));
const api = vi.hoisted(() => ({
  list: vi.fn(),
  add: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  test: vi.fn(),
  discover: vi.fn(),
  rules: vi.fn(async () => []),
  setGeocodeLocations: vi.fn(),
  saveRules: vi.fn(),
}));
vi.mock("../../../../lib/api/dawarichStays", () => ({
  dawarichStaysApi: { choices: vi.fn(async () => ({ places: [], trips: [] })) },
}));
vi.mock("../../../../lib/api/calendarSources", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../lib/api/calendarSources")>()),
  calendarSourcesApi: api,
}));

import CalendarSourcesSection from "../CalendarSourcesSection";
import { resetFeatureNoticeStore } from "../../../../lib/featureNoticeStore";

const SOURCE = {
  id: "s1",
  label: "Arbeit",
  kind: "ics" as const,
  enabled: true,
  icsHost: "calendar.example.com",
  caldavUrl: null,
  caldavUsername: null,
  credentialSet: true,
  collections: [],
  lastStatus: null,
  lastErrorCode: null,
  lastCheckedAt: null,
};
const NOTICE_TEXT = "externalServices:featureNotice.texts.calendar";

beforeEach(() => {
  resetFeatureNoticeStore();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  notices.list.mockResolvedValue({});
  notices.acknowledge.mockResolvedValue({ calendar: { at: "2026-12-05T00:00:00.000Z" } });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Object.values(api).forEach((f) => f.mockReset());
  Object.values(notices).forEach((f) => f.mockReset());
  api.rules.mockResolvedValue([]);
});

describe("calendar source: one-time notice", () => {
  it("an account without a source meets no notice when it only opens the settings", async () => {
    api.list.mockResolvedValue({ sources: [], blocked: null, geocodeLocations: false });
    render(<CalendarSourcesSection />);
    await screen.findByText("suggestionSources:calendar.add");
    await waitFor(() => expect(notices.list).toHaveBeenCalled());
    expect(screen.queryByTestId("feature-notice-text")).toBeNull();
  });

  it("adding the first source shows the notice once, remembers it, then opens the form", async () => {
    api.list.mockResolvedValue({ sources: [], blocked: null, geocodeLocations: false });
    render(<CalendarSourcesSection />);
    await userEvent.click(await screen.findByText("suggestionSources:calendar.add"));
    expect((await screen.findByTestId("feature-notice-text")).textContent).toContain(NOTICE_TEXT);
    // Nothing was added before the notice was confirmed.
    expect(screen.queryByTestId("calendar-source-form")).toBeNull();
    await userEvent.click(screen.getByTestId("feature-notice-confirm"));
    await waitFor(() => expect(notices.acknowledge).toHaveBeenCalledWith("calendar"));
    expect(await screen.findByTestId("calendar-source-form")).toBeTruthy();
    expect(screen.queryByTestId("feature-notice-text")).toBeNull();
    expect(notices.acknowledge).toHaveBeenCalledTimes(1);
  });

  it("an account that already reads a calendar gets the notice when it opens the settings, and can close it", async () => {
    api.list.mockResolvedValue({ sources: [SOURCE], blocked: null, geocodeLocations: false });
    render(<CalendarSourcesSection />);
    expect(await screen.findByTestId("feature-notice-text")).toBeTruthy();
    // Existing accounts are informed, not blocked: closing keeps the source as it was.
    await userEvent.click(screen.getByText("externalServices:featureNotice.cancel"));
    expect(screen.queryByTestId("feature-notice-text")).toBeNull();
    expect(api.update).not.toHaveBeenCalled();
    expect(notices.acknowledge).not.toHaveBeenCalled();
  });

  it("an acknowledged notice is not shown again", async () => {
    notices.list.mockResolvedValue({ calendar: { at: "2026-12-05T00:00:00.000Z" } });
    api.list.mockResolvedValue({ sources: [SOURCE], blocked: null, geocodeLocations: false });
    render(<CalendarSourcesSection />);
    await screen.findByText(/calendar\.example\.com/);
    await waitFor(() => expect(notices.list).toHaveBeenCalled());
    expect(screen.queryByTestId("feature-notice-text")).toBeNull();
  });

  it("the geocoder switch keeps its own confirmation and does not ask for the notice again", async () => {
    notices.list.mockResolvedValue({ calendar: { at: "2026-12-05T00:00:00.000Z" } });
    api.list.mockResolvedValue({ sources: [SOURCE], blocked: null, geocodeLocations: false });
    api.setGeocodeLocations.mockResolvedValue({});
    render(<CalendarSourcesSection />);
    await userEvent.click(await screen.findByLabelText("suggestionSources:calendar.geocode.label"));
    await waitFor(() => expect(api.setGeocodeLocations).toHaveBeenCalled());
    expect(screen.queryByTestId("feature-notice-text")).toBeNull();
  });
});
