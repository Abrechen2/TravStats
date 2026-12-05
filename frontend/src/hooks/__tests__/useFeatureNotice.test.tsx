import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import de from "../../i18n/resources/de/externalServices.json";
import en from "../../i18n/resources/en/externalServices.json";

vi.mock("../useTranslation", () => ({
  useTranslation: () => ({
    t: (k: string, o?: Record<string, unknown>) => (o ? `${k}${JSON.stringify(o)}` : k),
  }),
}));
const notices = vi.hoisted(() => ({ list: vi.fn(), acknowledge: vi.fn() }));
vi.mock("../../lib/api/featureNotices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/api/featureNotices")>()),
  featureNoticesApi: notices,
}));

import { useFeatureNotice } from "../useFeatureNotice";
import { resetFeatureNoticeStore } from "../../lib/featureNoticeStore";
import { FEATURE_NOTICE_IDS } from "../../lib/api/featureNotices";

const action = vi.fn();
function Probe({ activeNow = false }: { activeNow?: boolean }) {
  const notice = useFeatureNotice("mail", { activeNow });
  return (
    <>
      <button onClick={() => notice.gate(action)}>switch on</button>
      {notice.dialog}
    </>
  );
}

beforeEach(() => {
  resetFeatureNoticeStore();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  notices.list.mockResolvedValue({});
  notices.acknowledge.mockResolvedValue({ mail: { at: "2026-12-05T00:00:00.000Z" } });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  action.mockReset();
  notices.list.mockReset();
  notices.acknowledge.mockReset();
});

describe("useFeatureNotice", () => {
  it("shows the notice once, runs the action only after it was stored, and then never again", async () => {
    render(<Probe />);
    await userEvent.click(screen.getByText("switch on"));
    expect(await screen.findByTestId("feature-notice-text")).toBeTruthy();
    expect(action).not.toHaveBeenCalled();
    await userEvent.click(screen.getByTestId("feature-notice-confirm"));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(1));
    expect(notices.acknowledge).toHaveBeenCalledWith("mail");
    await userEvent.click(screen.getByText("switch on"));
    await waitFor(() => expect(action).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("feature-notice-text")).toBeNull();
    expect(notices.acknowledge).toHaveBeenCalledTimes(1);
  });

  it("cancelling the notice switches nothing on", async () => {
    render(<Probe />);
    await userEvent.click(screen.getByText("switch on"));
    await userEvent.click(await screen.findByText("externalServices:featureNotice.cancel"));
    expect(action).not.toHaveBeenCalled();
    expect(notices.acknowledge).not.toHaveBeenCalled();
  });

  it("a failed save is shown and the action does not run", async () => {
    notices.acknowledge.mockRejectedValue(new Error("down"));
    render(<Probe />);
    await userEvent.click(screen.getByText("switch on"));
    await userEvent.click(await screen.findByTestId("feature-notice-confirm"));
    expect(await screen.findByTestId("feature-notice-failed")).toBeTruthy();
    expect(action).not.toHaveBeenCalled();
  });

  it("a feature already in use shows the notice when its settings open, not before", async () => {
    render(<Probe activeNow />);
    expect(await screen.findByTestId("feature-notice-text")).toBeTruthy();
    cleanup();
    resetFeatureNoticeStore();
    render(<Probe />);
    await waitFor(() => expect(notices.list).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId("feature-notice-text")).toBeNull();
  });

  it("an unreadable acknowledgement state never opens a popup by itself", async () => {
    notices.list.mockRejectedValue(new Error("down"));
    render(<Probe activeNow />);
    await waitFor(() => expect(notices.list).toHaveBeenCalled());
    expect(screen.queryByTestId("feature-notice-text")).toBeNull();
  });
});

describe("useFeatureNotice session change", () => {
  it("an acknowledgement that finishes after a logout is not applied and runs nothing", async () => {
    let finish: (v: object) => void = () => {};
    notices.acknowledge.mockReturnValue(new Promise((r) => (finish = r)));
    render(<Probe />);
    await userEvent.click(screen.getByText("switch on"));
    await userEvent.click(await screen.findByTestId("feature-notice-confirm"));
    resetFeatureNoticeStore();
    finish({ mail: { at: "2026-12-05T00:00:00.000Z" } });
    await waitFor(() => expect(screen.queryByTestId("feature-notice-text")).toBeNull());
    expect(action).not.toHaveBeenCalled();
  });
});

describe("feature notice copy", () => {
  it.each(FEATURE_NOTICE_IDS)("%s has a title and a text in German and English", (id) => {
    for (const locale of [de, en]) {
      expect(locale.featureNotice.titles[id]).toBeTruthy();
      expect(locale.featureNotice.texts[id]).toBeTruthy();
    }
    expect(de.featureNotice.texts[id]).not.toBe(en.featureNotice.texts[id]);
  });
});
