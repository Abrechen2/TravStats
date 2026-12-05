import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../../../hooks/useTranslation", () => ({
  useTranslation: () => ({
    t: (k: string, o?: Record<string, unknown>) => (o ? `${k}${JSON.stringify(o)}` : k),
    i18n: { language: "de" },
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
  rotate: vi.fn(),
  test: vi.fn(),
  backfill: vi.fn(),
  reask: vi.fn(),
  capabilities: vi.fn(),
  setCallRetentionDays: vi.fn(),
}));
vi.mock("../../../../lib/api/suggestionPlugins", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../lib/api/suggestionPlugins")>()),
  suggestionPluginsApi: api,
}));

import PluginsSection from "../PluginsSection";
import { resetFeatureNoticeStore } from "../../../../lib/featureNoticeStore";

const OFF = {
  id: "p1",
  name: "Archiv",
  url: "https://plugin.example.com/hook",
  precision: "100m" as const,
  enabled: false,
  backfillAllowed: false,
  secretSet: true,
  lastVersion: null,
  lastOutcome: null,
  lastCalledAt: null,
  lastErrorAt: null,
  retryAt: null,
};

beforeEach(() => {
  resetFeatureNoticeStore();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  api.list.mockResolvedValue({ plugins: [OFF], blocked: null });
  api.capabilities.mockResolvedValue({ capabilities: [], maintenance: false, error: null });
  api.update.mockResolvedValue({ ...OFF, enabled: true });
  notices.list.mockResolvedValue({});
  notices.acknowledge.mockResolvedValue({ plugin: { at: "2026-12-05T00:00:00.000Z" } });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Object.values(api).forEach((f) => f.mockReset());
  Object.values(notices).forEach((f) => f.mockReset());
});

describe("suggestion plugin: one-time notice", () => {
  it("switching a disabled plugin on asks first, and cancelling leaves it off", async () => {
    render(<PluginsSection />);
    await userEvent.click(await screen.findByLabelText("Archiv"));
    expect((await screen.findByTestId("feature-notice-text")).textContent).toContain(
      "plugin.example.com"
    );
    expect(api.update).not.toHaveBeenCalled();
    await userEvent.click(screen.getByText("externalServices:featureNotice.cancel"));
    expect(api.update).not.toHaveBeenCalled();
  });

  it("confirming stores the acknowledgement, then switches the plugin on", async () => {
    render(<PluginsSection />);
    await userEvent.click(await screen.findByLabelText("Archiv"));
    await userEvent.click(await screen.findByTestId("feature-notice-confirm"));
    await waitFor(() => expect(api.update).toHaveBeenCalledWith("p1", { enabled: true }));
    expect(notices.acknowledge).toHaveBeenCalledWith("plugin");
  });

  it("a new session does not inherit the previous account's acknowledgements", async () => {
    notices.list.mockResolvedValue({ plugin: { at: "2026-12-05T00:00:00.000Z" } });
    const first = render(<PluginsSection />);
    await userEvent.click(await screen.findByLabelText("Archiv"));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    first.unmount();
    // Logout/login without a page reload: the next account has acknowledged nothing.
    resetFeatureNoticeStore();
    notices.list.mockResolvedValue({});
    render(<PluginsSection />);
    await userEvent.click(await screen.findByLabelText("Archiv"));
    expect(await screen.findByTestId("feature-notice-text")).toBeTruthy();
    expect(api.update).toHaveBeenCalledTimes(1);
  });
});
